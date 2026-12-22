/* ============================================================================
HOMURA · 桌面端系统原生 TTS 后端
----------------------------------------------------------------------------
- macOS: 动态调用 AVFAudio 的 AVSpeechSynthesizer（不引入未缓存 crate）。
- Windows: 通过受控 PowerShell 后台进程调用 System.Speech.Synthesis，stdin
  传 JSON 杜绝命令注入，支持列音色、语速、音量、暂停/恢复/停止与事件回调。
- Linux: 纯 Rust SSIP 客户端连接 speech-dispatcher，不可用时回退 spd-say。
- Android / 其他平台: 返回 unsupported（Android 原生走 android-tts 插件）。
所有平台共享基于单调 token 的事件门控，新朗读启动时立即 cancel 旧句，防止
迟到的 end/cancel 事件污染当前朗读状态。
========================================================================== */

use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;

#[derive(Clone, Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TtsNativeCapabilities {
    pub supported: bool,
    pub backend: String,
    pub supports_pitch: bool,
    pub supports_pause: bool,
}

#[derive(Clone, Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TtsNativeVoice {
    pub id: String,
    pub name: String,
    pub lang: String,
    pub local: bool,
}

#[derive(Clone, Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TtsNativeEvent {
    pub event: String,
    pub utterance_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl TtsNativeEvent {
    fn start(utterance_id: String) -> Self {
        Self {
            event: "start".to_string(),
            utterance_id,
            message: None,
        }
    }

    fn end(utterance_id: String) -> Self {
        Self {
            event: "end".to_string(),
            utterance_id,
            message: None,
        }
    }

    fn cancel(utterance_id: String) -> Self {
        Self {
            event: "cancel".to_string(),
            utterance_id,
            message: None,
        }
    }

    fn error(utterance_id: String, message: String) -> Self {
        Self {
            event: "error".to_string(),
            utterance_id,
            message: Some(message),
        }
    }
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TtsNativeSpeakArgs {
    pub utterance_id: String,
    pub text: String,
    pub voice_id: Option<String>,
    pub rate: f32,
    pub pitch: f32,
    pub volume: f32,
}

#[derive(Debug, Clone)]
struct NormalizedSpeakArgs {
    utterance_id: String,
    text: String,
    voice_id: Option<String>,
    rate: f32,
    pitch: f32,
    volume: f32,
}

fn validate_and_normalize(args: TtsNativeSpeakArgs) -> Result<NormalizedSpeakArgs, String> {
    let utterance_id = args.utterance_id.trim().to_string();
    if utterance_id.is_empty() {
        return Err("TTS utteranceId 不能为空".into());
    }
    if args.text.trim().is_empty() {
        return Err("TTS 朗读文本不能为空".into());
    }
    let voice_id = args
        .voice_id
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty());
    let rate = if args.rate.is_finite() {
        args.rate.clamp(0.5, 3.0)
    } else {
        1.0
    };
    let pitch = if args.pitch.is_finite() {
        args.pitch.clamp(0.5, 2.0)
    } else {
        1.0
    };
    let volume = if args.volume.is_finite() {
        args.volume.clamp(0.0, 1.0)
    } else {
        1.0
    };
    Ok(NormalizedSpeakArgs {
        utterance_id,
        text: args.text,
        voice_id,
        rate,
        pitch,
        volume,
    })
}

// ---------------------------------------------------------------------------
// 通用单调 token 事件追踪器：保证新句启动前 cancel 旧句且屏蔽迟到事件
// ---------------------------------------------------------------------------

type EventSink = Arc<dyn Fn(TtsNativeEvent) + Send + Sync>;

struct ActiveSlot {
    token: u64,
    utterance_id: String,
    sink: EventSink,
}

#[derive(Default)]
struct TrackerInner {
    next_token: u64,
    active: Option<ActiveSlot>,
}

#[derive(Clone, Default)]
struct UtteranceTracker {
    inner: Arc<Mutex<TrackerInner>>,
}

impl UtteranceTracker {
    fn begin(&self, utterance_id: String, sink: EventSink) -> u64 {
        let (token, cancelled) = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.next_token = guard.next_token.wrapping_add(1).max(1);
            let token = guard.next_token;
            let prev = guard.active.replace(ActiveSlot {
                token,
                utterance_id,
                sink,
            });
            (token, prev)
        };
        if let Some(prev) = cancelled {
            (prev.sink)(TtsNativeEvent::cancel(prev.utterance_id));
        }
        token
    }

    fn cancel_active(&self) {
        let prev = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.active.take()
        };
        if let Some(prev) = prev {
            (prev.sink)(TtsNativeEvent::cancel(prev.utterance_id));
        }
    }

    fn emit_start(&self, token: u64) {
        let event = {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .active
                .as_ref()
                .filter(|slot| slot.token == token)
                .map(|slot| (Arc::clone(&slot.sink), slot.utterance_id.clone()))
        };
        if let Some((sink, id)) = event {
            sink(TtsNativeEvent::start(id));
        }
    }

    fn emit_terminal(&self, token: u64, event: &str, message: Option<String>) {
        let slot = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if guard.active.as_ref().is_some_and(|s| s.token == token) {
                guard.active.take()
            } else {
                None
            }
        };
        if let Some(slot) = slot {
            let payload = match event {
                "end" => TtsNativeEvent::end(slot.utterance_id),
                "cancel" => TtsNativeEvent::cancel(slot.utterance_id),
                _ => TtsNativeEvent::error(
                    slot.utterance_id,
                    message.unwrap_or_else(|| "TTS 朗读失败".into()),
                ),
            };
            (slot.sink)(payload);
        }
    }
}

fn channel_sink(channel: Channel<TtsNativeEvent>) -> EventSink {
    Arc::new(move |event| {
        let _ = channel.send(event);
    })
}

// ---------------------------------------------------------------------------
// 跨平台语速/音调/音量映射辅助函数（提取出来便于在任意平台做单元测试）
// ---------------------------------------------------------------------------

#[cfg(any(target_os = "macos", test))]
fn map_av_speech_rate(rate: f32, min: f32, default: f32, max: f32) -> f32 {
    let r = if rate.is_finite() {
        rate.clamp(0.5, 3.0)
    } else {
        1.0
    };
    let mapped = if r <= 1.0 {
        let t = (r - 0.5) / 0.5;
        default - (default - min) * 0.45 * (1.0 - t)
    } else {
        let t = (r - 1.0) / 2.0;
        default + (max - default) * 0.75 * t
    };
    mapped.clamp(min, max)
}

#[cfg(any(target_os = "windows", test))]
fn map_sapi_rate(rate: f32) -> i32 {
    let r = if rate.is_finite() {
        rate.clamp(0.5, 3.0)
    } else {
        1.0
    };
    let mapped = if r <= 1.0 {
        (r - 1.0) * 10.0 // 0.5 -> -5, 1.0 -> 0
    } else {
        (r - 1.0) * 5.0 // 2.0 -> 5, 3.0 -> 10
    };
    (mapped.round() as i32).clamp(-10, 10)
}

#[cfg(any(target_os = "windows", test))]
fn map_sapi_volume(volume: f32) -> i32 {
    let v = if volume.is_finite() {
        volume.clamp(0.0, 1.0)
    } else {
        1.0
    };
    ((v * 100.0).round() as i32).clamp(0, 100)
}

#[cfg(any(
    all(unix, not(target_os = "macos"), not(target_os = "android")),
    test
))]
mod ssip_proto {
    use super::TtsNativeVoice;

    pub(super) fn escape_text(text: &str) -> String {
        let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
        let mut out = String::with_capacity(normalized.len() + 16);
        for (idx, line) in normalized.split('\n').enumerate() {
            if idx > 0 {
                out.push_str("\r\n");
            }
            let cleaned = line.replace('\0', "");
            if cleaned.starts_with('.') {
                out.push('.');
            }
            out.push_str(&cleaned);
        }
        out
    }

    pub(super) fn sanitize_param(value: &str) -> String {
        value
            .chars()
            .filter(|c| !matches!(c, '\r' | '\n' | '\0'))
            .collect()
    }

    pub(super) fn map_rate(rate: f32) -> i32 {
        let r = if rate.is_finite() {
            rate.clamp(0.5, 3.0)
        } else {
            1.0
        };
        let mapped = if r <= 1.0 {
            (r - 1.0) * 100.0 // 0.5 -> -50, 1.0 -> 0
        } else {
            (r - 1.0) * 50.0 // 2.0 -> 50, 3.0 -> 100
        };
        (mapped.round() as i32).clamp(-100, 100)
    }

    pub(super) fn map_pitch(pitch: f32) -> i32 {
        let p = if pitch.is_finite() {
            pitch.clamp(0.5, 2.0)
        } else {
            1.0
        };
        (((p - 1.0) * 100.0).round() as i32).clamp(-100, 100)
    }

    pub(super) fn map_volume(volume: f32) -> i32 {
        let v = if volume.is_finite() {
            volume.clamp(0.0, 1.0)
        } else {
            1.0
        };
        ((v * 200.0 - 100.0).round() as i32).clamp(-100, 100)
    }

    pub(super) fn parse_response_line(line: &str) -> Option<(u16, bool, &str)> {
        let bytes = line.as_bytes();
        if bytes.len() < 4
            || !bytes[0].is_ascii_digit()
            || !bytes[1].is_ascii_digit()
            || !bytes[2].is_ascii_digit()
        {
            return None;
        }
        let code = line[..3].parse::<u16>().ok()?;
        let sep = bytes[3];
        if sep != b'-' && sep != b' ' {
            return None;
        }
        Some((code, sep == b'-', line[4..].trim_end_matches(&['\r', '\n'][..])))
    }

    pub(super) fn parse_event_code(code: u16) -> Option<&'static str> {
        match code {
            701 => Some("start"),
            702 => Some("end"),
            703 => Some("cancel"),
            _ => None,
        }
    }

    pub(super) fn parse_voice_entry(text: &str) -> Option<TtsNativeVoice> {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return None;
        }
        let mut parts = trimmed.split('\t').map(str::trim);
        let name = parts.next()?;
        let lang = parts.next().unwrap_or("");
        if name.is_empty() {
            return None;
        }
        Some(TtsNativeVoice {
            id: name.to_string(),
            name: name.to_string(),
            lang: lang.to_string(),
            local: true,
        })
    }

    #[derive(Debug, PartialEq, Eq)]
    pub(super) enum SsipAddress {
        Unix(String),
        Tcp(String, u16),
    }

    pub(super) fn parse_address(raw: &str) -> Option<SsipAddress> {
        let trimmed = raw.trim();
        if let Some(path) = trimmed.strip_prefix("unix_socket:") {
            let path = path.trim();
            return (!path.is_empty()).then(|| SsipAddress::Unix(path.to_string()));
        }
        if let Some(rest) = trimmed.strip_prefix("inet_socket:") {
            let rest = rest.trim();
            if rest.is_empty() {
                return None;
            }
            if let Some(bracketed) = rest.strip_prefix('[') {
                let (host, tail) = bracketed.split_once(']')?;
                let port = match tail.strip_prefix(':') {
                    Some(p) => p.parse::<u16>().ok()?,
                    None => 6560,
                };
                return Some(SsipAddress::Tcp(host.to_string(), port));
            }
            if let Some((host, port_str)) = rest.rsplit_once(':') {
                if let Ok(port) = port_str.parse::<u16>() {
                    if !host.is_empty() {
                        return Some(SsipAddress::Tcp(host.to_string(), port));
                    }
                }
            }
            return Some(SsipAddress::Tcp(rest.to_string(), 6560));
        }
        None
    }
}

// ---------------------------------------------------------------------------
// 公共状态与 Tauri Commands
// ---------------------------------------------------------------------------

#[derive(Default)]
pub struct TtsNativeState {
    backend: platform::Backend,
}

impl TtsNativeState {
    pub fn stop_all(&self) {
        self.backend.stop_all();
    }
}

#[tauri::command]
pub async fn tts_native_capabilities() -> TtsNativeCapabilities {
    platform::capabilities().await
}

#[tauri::command]
pub async fn tts_native_list_voices() -> Vec<TtsNativeVoice> {
    platform::list_voices().await
}

#[tauri::command]
pub async fn tts_native_speak(
    state: tauri::State<'_, TtsNativeState>,
    args: TtsNativeSpeakArgs,
    on_event: Channel<TtsNativeEvent>,
) -> Result<(), String> {
    let normalized = validate_and_normalize(args)?;
    state.backend.speak(normalized, channel_sink(on_event))
}

#[tauri::command]
pub async fn tts_native_pause(state: tauri::State<'_, TtsNativeState>) -> Result<(), String> {
    state.backend.pause()
}

#[tauri::command]
pub async fn tts_native_resume(state: tauri::State<'_, TtsNativeState>) -> Result<(), String> {
    state.backend.resume()
}

#[tauri::command]
pub async fn tts_native_stop(state: tauri::State<'_, TtsNativeState>) -> Result<(), String> {
    state.backend.stop()
}

// ---------------------------------------------------------------------------
// macOS 实现：动态调用 AVFAudio（AVSpeechSynthesizer）
// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use objc2::rc::{autoreleasepool, Allocated, Retained};
    use objc2::runtime::{AnyClass, AnyObject, Bool, NSObject};
    use objc2::{define_class, msg_send, AnyThread, DeclaredClass};
    use objc2_foundation::NSString;
    use std::collections::HashMap;
    use std::sync::mpsc;

    #[link(name = "AVFAudio", kind = "framework")]
    extern "C" {
        static AVSpeechUtteranceMinimumSpeechRate: f32;
        static AVSpeechUtteranceDefaultSpeechRate: f32;
        static AVSpeechUtteranceMaximumSpeechRate: f32;
    }

    const AV_SPEECH_BOUNDARY_IMMEDIATE: isize = 0;

    fn av_classes() -> Option<(&'static AnyClass, &'static AnyClass, &'static AnyClass)> {
        let synth = AnyClass::get(c"AVSpeechSynthesizer")?;
        let utterance = AnyClass::get(c"AVSpeechUtterance")?;
        let voice = AnyClass::get(c"AVSpeechSynthesisVoice")?;
        Some((synth, utterance, voice))
    }

    pub(super) fn speech_rate_bounds() -> (f32, f32, f32) {
        unsafe {
            let min = AVSpeechUtteranceMinimumSpeechRate;
            let default = AVSpeechUtteranceDefaultSpeechRate;
            let max = AVSpeechUtteranceMaximumSpeechRate;
            if min.is_finite() && default.is_finite() && max.is_finite() && min < max {
                (min, default.clamp(min, max), max)
            } else {
                (0.0, 0.5, 1.0)
            }
        }
    }

    fn nsstring_to_string(obj: *mut AnyObject) -> String {
        if obj.is_null() {
            return String::new();
        }
        unsafe {
            let ns: &NSString = &*(obj.cast::<NSString>());
            ns.to_string()
        }
    }

    struct DelegateState {
        tracker: UtteranceTracker,
        tokens: Mutex<HashMap<usize, u64>>,
    }

    impl DelegateState {
        fn register(&self, utterance_ptr: usize, token: u64) {
            let mut guard = self.tokens.lock().unwrap_or_else(|e| e.into_inner());
            if guard.len() > 64 {
                guard.retain(|_, existing| *existing + 32 >= token);
            }
            guard.insert(utterance_ptr, token);
        }

        fn lookup(&self, utterance_ptr: usize) -> Option<u64> {
            let guard = self.tokens.lock().unwrap_or_else(|e| e.into_inner());
            guard.get(&utterance_ptr).copied()
        }

        fn take(&self, utterance_ptr: usize) -> Option<u64> {
            let mut guard = self.tokens.lock().unwrap_or_else(|e| e.into_inner());
            guard.remove(&utterance_ptr)
        }
    }

    struct DelegateIvars {
        state: Arc<DelegateState>,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "HomuraTtsSpeechDelegate"]
        #[ivars = DelegateIvars]
        struct HomuraTtsSpeechDelegate;

        impl HomuraTtsSpeechDelegate {
            #[unsafe(method(speechSynthesizer:didStartSpeechUtterance:))]
            fn did_start(&self, _synth: *mut AnyObject, utterance: *mut AnyObject) {
                let ptr = utterance as usize;
                let ivars = self.ivars();
                if let Some(token) = ivars.state.lookup(ptr) {
                    ivars.state.tracker.emit_start(token);
                }
            }

            #[unsafe(method(speechSynthesizer:didFinishSpeechUtterance:))]
            fn did_finish(&self, _synth: *mut AnyObject, utterance: *mut AnyObject) {
                let ptr = utterance as usize;
                let ivars = self.ivars();
                if let Some(token) = ivars.state.take(ptr) {
                    ivars.state.tracker.emit_terminal(token, "end", None);
                }
            }

            #[unsafe(method(speechSynthesizer:didCancelSpeechUtterance:))]
            fn did_cancel(&self, _synth: *mut AnyObject, utterance: *mut AnyObject) {
                let ptr = utterance as usize;
                let ivars = self.ivars();
                if let Some(token) = ivars.state.take(ptr) {
                    ivars.state.tracker.emit_terminal(token, "cancel", None);
                }
            }
        }
    );

    impl HomuraTtsSpeechDelegate {
        fn new(state: Arc<DelegateState>) -> Retained<Self> {
            let this: Allocated<Self> = Self::alloc();
            let this = this.set_ivars(DelegateIvars { state });
            unsafe { msg_send![super(this), init] }
        }
    }

    enum WorkerCmd {
        Speak {
            token: u64,
            args: NormalizedSpeakArgs,
        },
        Pause,
        Resume,
        Stop,
    }

    struct WorkerHandle {
        tx: mpsc::Sender<WorkerCmd>,
    }

    #[derive(Default)]
    pub(super) struct Backend {
        tracker: UtteranceTracker,
        worker: Mutex<Option<WorkerHandle>>,
    }

    impl Backend {
        fn ensure_worker(&self) -> Result<mpsc::Sender<WorkerCmd>, String> {
            let mut guard = self.worker.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(handle) = guard.as_ref() {
                return Ok(handle.tx.clone());
            }
            if av_classes().is_none() {
                return Err("当前 macOS 环境不支持 AVSpeechSynthesizer".into());
            }
            let (tx, rx) = mpsc::channel::<WorkerCmd>();
            let tracker = self.tracker.clone();
            std::thread::Builder::new()
                .name("homura-tts-macos".into())
                .spawn(move || run_worker(rx, tracker))
                .map_err(|e| format!("启动 macOS TTS 线程失败: {e}"))?;
            *guard = Some(WorkerHandle { tx: tx.clone() });
            Ok(tx)
        }

        pub(super) fn speak(
            &self,
            args: NormalizedSpeakArgs,
            sink: EventSink,
        ) -> Result<(), String> {
            let tx = self.ensure_worker()?;
            let token = self.tracker.begin(args.utterance_id.clone(), sink);
            tx.send(WorkerCmd::Speak { token, args }).map_err(|_| {
                self.tracker
                    .emit_terminal(token, "error", Some("macOS TTS 工作线程已退出".into()));
                "macOS TTS 工作线程已退出".to_string()
            })
        }

        pub(super) fn pause(&self) -> Result<(), String> {
            let tx = self.ensure_worker()?;
            tx.send(WorkerCmd::Pause)
                .map_err(|_| "macOS TTS 工作线程已退出".to_string())
        }

        pub(super) fn resume(&self) -> Result<(), String> {
            let tx = self.ensure_worker()?;
            tx.send(WorkerCmd::Resume)
                .map_err(|_| "macOS TTS 工作线程已退出".to_string())
        }

        pub(super) fn stop(&self) -> Result<(), String> {
            self.tracker.cancel_active();
            let guard = self.worker.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(handle) = guard.as_ref() {
                let _ = handle.tx.send(WorkerCmd::Stop);
            }
            Ok(())
        }

        pub(super) fn stop_all(&self) {
            let _ = self.stop();
        }
    }

    fn run_worker(rx: mpsc::Receiver<WorkerCmd>, tracker: UtteranceTracker) {
        let Some((synth_cls, utterance_cls, voice_cls)) = av_classes() else {
            return;
        };

        let delegate_state = Arc::new(DelegateState {
            tracker: tracker.clone(),
            tokens: Mutex::new(HashMap::new()),
        });

        let (synth, delegate): (Retained<NSObject>, Retained<HomuraTtsSpeechDelegate>) = unsafe {
            let obj: *mut NSObject = msg_send![synth_cls, new];
            let Some(synth) = Retained::from_raw(obj) else {
                return;
            };
            let delegate = HomuraTtsSpeechDelegate::new(Arc::clone(&delegate_state));
            let delegate_ref: &NSObject = &delegate;
            let _: () = msg_send![&*synth, setDelegate: delegate_ref];
            (synth, delegate)
        };

        let (min_rate, default_rate, max_rate) = speech_rate_bounds();

        while let Ok(cmd) = rx.recv() {
            autoreleasepool(|_| unsafe {
                match cmd {
                    WorkerCmd::Speak { token, args } => {
                        let _: Bool = msg_send![
                            &*synth,
                            stopSpeakingAtBoundary: AV_SPEECH_BOUNDARY_IMMEDIATE
                        ];

                        let ns_text = NSString::from_str(&args.text);
                        let raw_utt: *mut AnyObject =
                            msg_send![utterance_cls, speechUtteranceWithString: &*ns_text];
                        if raw_utt.is_null() {
                            tracker.emit_terminal(
                                token,
                                "error",
                                Some("创建 AVSpeechUtterance 失败".into()),
                            );
                            return;
                        }

                        if let Some(voice_id) = args.voice_id.as_deref() {
                            let ns_voice_id = NSString::from_str(voice_id);
                            let voice: *mut AnyObject =
                                msg_send![voice_cls, voiceWithIdentifier: &*ns_voice_id];
                            if !voice.is_null() {
                                let _: () = msg_send![raw_utt, setVoice: voice];
                            }
                        }

                        let rate = map_av_speech_rate(args.rate, min_rate, default_rate, max_rate);
                        let _: () = msg_send![raw_utt, setRate: rate];
                        let _: () = msg_send![raw_utt, setPitchMultiplier: args.pitch];
                        let _: () = msg_send![raw_utt, setVolume: args.volume];

                        delegate_state.register(raw_utt as usize, token);
                        let _: () = msg_send![&*synth, speakUtterance: raw_utt];
                    }
                    WorkerCmd::Pause => {
                        let _: Bool = msg_send![
                            &*synth,
                            pauseSpeakingAtBoundary: AV_SPEECH_BOUNDARY_IMMEDIATE
                        ];
                    }
                    WorkerCmd::Resume => {
                        let _: Bool = msg_send![&*synth, continueSpeaking];
                    }
                    WorkerCmd::Stop => {
                        let _: Bool = msg_send![
                            &*synth,
                            stopSpeakingAtBoundary: AV_SPEECH_BOUNDARY_IMMEDIATE
                        ];
                    }
                }
            });
        }

        // 退出前清理 delegate 引用
        unsafe {
            let nil: *mut NSObject = std::ptr::null_mut();
            let _: () = msg_send![&*synth, setDelegate: nil];
        }
        drop(delegate);
    }

    pub(super) async fn capabilities() -> TtsNativeCapabilities {
        let supported = av_classes().is_some();
        TtsNativeCapabilities {
            supported,
            backend: if supported {
                "macos-avspeech".to_string()
            } else {
                "unsupported".to_string()
            },
            supports_pitch: supported,
            supports_pause: supported,
        }
    }

    pub(super) async fn list_voices() -> Vec<TtsNativeVoice> {
        tauri::async_runtime::spawn_blocking(|| {
            autoreleasepool(|_| unsafe {
                let Some((_, _, voice_cls)) = av_classes() else {
                    return Vec::new();
                };
                let voices: *mut AnyObject = msg_send![voice_cls, speechVoices];
                if voices.is_null() {
                    return Vec::new();
                }
                let count: usize = msg_send![voices, count];
                let mut out = Vec::with_capacity(count);
                for idx in 0..count {
                    let voice: *mut AnyObject = msg_send![voices, objectAtIndex: idx];
                    if voice.is_null() {
                        continue;
                    }
                    let id_obj: *mut AnyObject = msg_send![voice, identifier];
                    let name_obj: *mut AnyObject = msg_send![voice, name];
                    let lang_obj: *mut AnyObject = msg_send![voice, language];
                    let id = nsstring_to_string(id_obj);
                    let name = nsstring_to_string(name_obj);
                    let lang = nsstring_to_string(lang_obj);
                    if !id.is_empty() {
                        out.push(TtsNativeVoice {
                            id,
                            name,
                            lang,
                            local: true,
                        });
                    }
                }
                out
            })
        })
        .await
        .unwrap_or_default()
    }
}

// ---------------------------------------------------------------------------
// Windows 实现：受控 PowerShell 后台进程封装 System.Speech.Synthesis
// ---------------------------------------------------------------------------

#[cfg(target_os = "windows")]
mod platform {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::os::windows::process::CommandExt;
    use std::process::{Child, ChildStdin, Command, Stdio};

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    // 静态 PowerShell 守护脚本：所有动态文本均通过 stdin 的单行 JSON 传入，杜绝命令注入。
    const PS_WORKER_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.SetOutputToDefaultAudioDevice()
$currentId = ''
$currentPrompt = $null

function Emit-Event([string]$ev, [string]$id, [string]$msg) {
  $obj = @{ event = $ev; utteranceId = $id }
  if ($msg -ne '') { $obj.message = $msg }
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}

Register-ObjectEvent -InputObject $synth -EventName SpeakStarted -SourceIdentifier 'HomuraStart' | Out-Null
Register-ObjectEvent -InputObject $synth -EventName SpeakCompleted -SourceIdentifier 'HomuraDone' | Out-Null

$readTask = [Console]::In.ReadLineAsync()
$running = $true

while ($running) {
  foreach ($ev in (Get-Event)) {
    try {
      if ($ev.SourceIdentifier -eq 'HomuraStart') {
        if ($null -ne $currentPrompt -and [object]::ReferenceEquals($ev.SourceEventArgs.Prompt, $currentPrompt) -and $currentId -ne '') {
          Emit-Event 'start' $currentId ''
        }
      } elseif ($ev.SourceIdentifier -eq 'HomuraDone') {
        $eventArgs = $ev.SourceEventArgs
        if ($null -ne $currentPrompt -and [object]::ReferenceEquals($eventArgs.Prompt, $currentPrompt)) {
          if ($eventArgs.Cancelled) {
            if ($currentId -ne '') { Emit-Event 'cancel' $currentId '' }
          } elseif ($null -ne $eventArgs.Error) {
            if ($currentId -ne '') { Emit-Event 'error' $currentId $eventArgs.Error.Message }
          } else {
            if ($currentId -ne '') { Emit-Event 'end' $currentId '' }
          }
          $currentId = ''
          $currentPrompt = $null
        }
      }
    } finally {
      Remove-Event -EventIdentifier $ev.EventIdentifier -ErrorAction SilentlyContinue
    }
  }

  if ($readTask.IsCompleted) {
    $line = $readTask.Result
    if ($null -eq $line) { break }
    $readTask = [Console]::In.ReadLineAsync()
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    try {
      $cmd = $line | ConvertFrom-Json
      switch ($cmd.cmd) {
        'speak' {
          $currentId = ''
          $currentPrompt = $null
          $synth.SpeakAsyncCancelAll()
          if ($null -ne $cmd.voiceId -and [string]$cmd.voiceId -ne '') {
            try { $synth.SelectVoice([string]$cmd.voiceId) } catch {}
          }
          $synth.Rate = [int]$cmd.rate
          $synth.Volume = [int]$cmd.volume
          $currentId = [string]$cmd.utteranceId
          $currentPrompt = $synth.SpeakAsync([string]$cmd.text)
        }
        'pause' { $synth.Pause() }
        'resume' { $synth.Resume() }
        'stop' {
          $synth.SpeakAsyncCancelAll()
          $currentId = ''
          $currentPrompt = $null
        }
        'quit' {
          $synth.SpeakAsyncCancelAll()
          $running = $false
        }
      }
    } catch {
      Emit-Event 'error' $currentId $_.Exception.Message
    }
  } else {
    Start-Sleep -Milliseconds 25
  }
}

Unregister-Event -SourceIdentifier 'HomuraStart' -ErrorAction SilentlyContinue
Unregister-Event -SourceIdentifier 'HomuraDone' -ErrorAction SilentlyContinue
$synth.Dispose()
"#;

    const PS_LIST_VOICES_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$list = @()
foreach ($v in $synth.GetInstalledVoices()) {
  if ($v.Enabled) {
    $info = $v.VoiceInfo
    $list += @{
      id = [string]$info.Name
      name = [string]$info.Name
      lang = [string]$info.Culture.Name
      local = $true
    }
  }
}
$synth.Dispose()
ConvertTo-Json -InputObject $list -Compress
"#;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct PsEvent {
        event: String,
        #[serde(default)]
        utterance_id: String,
        #[serde(default)]
        message: Option<String>,
    }

    struct WorkerProcess {
        child: Child,
        stdin: ChildStdin,
    }

    #[derive(Default)]
    pub(super) struct Backend {
        tracker: UtteranceTracker,
        utterance_tokens: Arc<Mutex<std::collections::HashMap<String, u64>>>,
        worker: Mutex<Option<WorkerProcess>>,
    }

    impl Backend {
        fn ensure_worker(&self) -> Result<(), String> {
            let mut guard = self.worker.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(worker) = guard.as_mut() {
                if matches!(worker.child.try_wait(), Ok(None)) {
                    return Ok(());
                }
                let _ = worker.child.wait();
                *guard = None;
            }

            let mut child = Command::new("powershell.exe")
                .args([
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-Command",
                    PS_WORKER_SCRIPT,
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("启动 Windows TTS PowerShell 进程失败: {e}"))?;

            let stdin = child
                .stdin
                .take()
                .ok_or_else(|| "无法打开 Windows TTS stdin".to_string())?;
            let stdout = child
                .stdout
                .take()
                .ok_or_else(|| "无法打开 Windows TTS stdout".to_string())?;

            let tracker = self.tracker.clone();
            let tokens = Arc::clone(&self.utterance_tokens);
            std::thread::Builder::new()
                .name("homura-tts-win-reader".into())
                .spawn(move || {
                    let reader = BufReader::new(stdout);
                    for line in reader.lines().map_while(Result::ok) {
                        let Ok(ev) = serde_json::from_str::<PsEvent>(&line) else {
                            continue;
                        };
                        let token = {
                            let mut map = tokens.lock().unwrap_or_else(|e| e.into_inner());
                            if ev.event == "start" {
                                map.get(&ev.utterance_id).copied()
                            } else {
                                map.remove(&ev.utterance_id)
                            }
                        };
                        if let Some(token) = token {
                            match ev.event.as_str() {
                                "start" => tracker.emit_start(token),
                                "end" => tracker.emit_terminal(token, "end", None),
                                "cancel" => tracker.emit_terminal(token, "cancel", None),
                                "error" => tracker.emit_terminal(token, "error", ev.message),
                                _ => {}
                            }
                        }
                    }
                })
                .map_err(|e| format!("启动 Windows TTS 读取线程失败: {e}"))?;

            *guard = Some(WorkerProcess { child, stdin });
            Ok(())
        }

        fn send_json(&self, payload: &serde_json::Value) -> Result<(), String> {
            self.ensure_worker()?;
            let mut guard = self.worker.lock().unwrap_or_else(|e| e.into_inner());
            let worker = guard
                .as_mut()
                .ok_or_else(|| "Windows TTS 进程不可用".to_string())?;
            let line = serde_json::to_string(payload)
                .map_err(|e| format!("序列化 Windows TTS 指令失败: {e}"))?;
            worker
                .stdin
                .write_all(line.as_bytes())
                .and_then(|_| worker.stdin.write_all(b"\n"))
                .and_then(|_| worker.stdin.flush())
                .map_err(|e| format!("写入 Windows TTS 指令失败: {e}"))
        }

        pub(super) fn speak(
            &self,
            args: NormalizedSpeakArgs,
            sink: EventSink,
        ) -> Result<(), String> {
            let token = self.tracker.begin(args.utterance_id.clone(), sink);
            {
                let mut map = self
                    .utterance_tokens
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                map.insert(args.utterance_id.clone(), token);
            }
            let payload = serde_json::json!({
                "cmd": "speak",
                "utteranceId": args.utterance_id,
                "text": args.text,
                "voiceId": args.voice_id,
                "rate": map_sapi_rate(args.rate),
                "volume": map_sapi_volume(args.volume),
            });
            if let Err(err) = self.send_json(&payload) {
                self.tracker
                    .emit_terminal(token, "error", Some(err.clone()));
                return Err(err);
            }
            Ok(())
        }

        pub(super) fn pause(&self) -> Result<(), String> {
            self.send_json(&serde_json::json!({ "cmd": "pause" }))
        }

        pub(super) fn resume(&self) -> Result<(), String> {
            self.send_json(&serde_json::json!({ "cmd": "resume" }))
        }

        pub(super) fn stop(&self) -> Result<(), String> {
            self.tracker.cancel_active();
            let mut guard = self.worker.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(worker) = guard.as_mut() {
                if matches!(worker.child.try_wait(), Ok(None)) {
                    let _ = worker.stdin.write_all(b"{\"cmd\":\"stop\"}\n");
                    let _ = worker.stdin.flush();
                } else {
                    let _ = worker.child.wait();
                    *guard = None;
                }
            }
            Ok(())
        }

        pub(super) fn stop_all(&self) {
            self.tracker.cancel_active();
            let mut guard = self.worker.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(mut worker) = guard.take() {
                let _ = worker.stdin.write_all(b"{\"cmd\":\"quit\"}\n");
                let _ = worker.stdin.flush();
                drop(worker.stdin);
                let _ = worker.child.kill();
                let _ = worker.child.wait();
            }
        }
    }

    pub(super) async fn capabilities() -> TtsNativeCapabilities {
        let supported = tauri::async_runtime::spawn_blocking(|| {
            Command::new("powershell.exe")
                .args([
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "Add-Type -AssemblyName System.Speech; $null = New-Object System.Speech.Synthesis.SpeechSynthesizer",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success())
        })
        .await
        .unwrap_or(false);

        TtsNativeCapabilities {
            supported,
            backend: if supported {
                "windows-sapi".to_string()
            } else {
                "unsupported".to_string()
            },
            supports_pitch: false,
            supports_pause: supported,
        }
    }

    pub(super) async fn list_voices() -> Vec<TtsNativeVoice> {
        #[derive(Deserialize)]
        struct RawVoice {
            id: String,
            name: String,
            lang: String,
            #[serde(default = "default_true")]
            local: bool,
        }
        fn default_true() -> bool {
            true
        }

        tauri::async_runtime::spawn_blocking(|| {
            let output = Command::new("powershell.exe")
                .args([
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-Command",
                    PS_LIST_VOICES_SCRIPT,
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .output()
                .ok()?;
            if !output.status.success() {
                return None;
            }
            let text = String::from_utf8_lossy(&output.stdout);
            let trimmed = text.trim();
            if trimmed.is_empty() {
                return Some(Vec::new());
            }
            if let Ok(list) = serde_json::from_str::<Vec<RawVoice>>(trimmed) {
                return Some(
                    list.into_iter()
                        .map(|v| TtsNativeVoice {
                            id: v.id,
                            name: v.name,
                            lang: v.lang,
                            local: v.local,
                        })
                        .collect(),
                );
            }
            serde_json::from_str::<RawVoice>(trimmed)
                .ok()
                .map(|v| {
                    vec![TtsNativeVoice {
                        id: v.id,
                        name: v.name,
                        lang: v.lang,
                        local: v.local,
                    }]
                })
        })
        .await
        .ok()
        .flatten()
        .unwrap_or_default()
    }
}

// ---------------------------------------------------------------------------
// Linux 实现：纯 Rust SSIP 客户端（speech-dispatcher）+ spd-say 回退
// ---------------------------------------------------------------------------

#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
mod platform {
    use super::ssip_proto::{self, SsipAddress};
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpStream;
    use std::os::unix::net::UnixStream;
    use std::process::{Child, Command, Stdio};
    use std::sync::mpsc;
    use std::time::Duration;

    trait ReadWrite: Read + Write + Send {}
    impl<T: Read + Write + Send> ReadWrite for T {}

    fn connect_ssip() -> Result<Box<dyn ReadWrite>, String> {
        let mut candidates = Vec::new();
        if let Ok(addr) = std::env::var("SPEECHD_ADDRESS") {
            if let Some(parsed) = ssip_proto::parse_address(&addr) {
                candidates.push(parsed);
            }
        }
        if let Ok(runtime_dir) = std::env::var("XDG_RUNTIME_DIR") {
            let trimmed = runtime_dir.trim();
            if !trimmed.is_empty() {
                candidates.push(SsipAddress::Unix(format!(
                    "{trimmed}/speech-dispatcher/speechd.sock"
                )));
            }
        }
        candidates.push(SsipAddress::Tcp("127.0.0.1".to_string(), 6560));

        let mut last_err = "无法连接 speech-dispatcher".to_string();
        for candidate in candidates {
            match candidate {
                SsipAddress::Unix(path) => match UnixStream::connect(&path) {
                    Ok(stream) => {
                        let _ = stream.set_read_timeout(Some(Duration::from_millis(200)));
                        let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
                        return Ok(Box::new(stream));
                    }
                    Err(e) => last_err = format!("连接 Unix socket 失败 ({path}): {e}"),
                },
                SsipAddress::Tcp(host, port) => {
                    let target = format!("{host}:{port}");
                    match TcpStream::connect(&target) {
                        Ok(stream) => {
                            let _ = stream.set_read_timeout(Some(Duration::from_millis(200)));
                            let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
                            return Ok(Box::new(stream));
                        }
                        Err(e) => last_err = format!("连接 SSIP TCP 失败 ({target}): {e}"),
                    }
                }
            }
        }
        Err(last_err)
    }

    fn has_spd_say() -> bool {
        Command::new("spd-say")
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }

    enum SsipCmd {
        Speak {
            token: u64,
            args: NormalizedSpeakArgs,
        },
        Pause,
        Resume,
        Stop,
    }

    #[derive(Default)]
    pub(super) struct Backend {
        tracker: UtteranceTracker,
        ssip_tx: Mutex<Option<mpsc::Sender<SsipCmd>>>,
        fallback_child: Arc<Mutex<Option<(u64, Child)>>>,
    }

    impl Backend {
        fn stop_fallback_child(&self) {
            let mut guard = self
                .fallback_child
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some((_, mut child)) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }

        fn ensure_ssip_worker(&self) -> Result<mpsc::Sender<SsipCmd>, String> {
            let mut guard = self.ssip_tx.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(tx) = guard.as_ref() {
                return Ok(tx.clone());
            }
            // 先尝试建立一次连接，确保 speech-dispatcher 可用
            let stream = connect_ssip()?;
            let (tx, rx) = mpsc::channel::<SsipCmd>();
            let tracker = self.tracker.clone();
            std::thread::Builder::new()
                .name("homura-tts-ssip".into())
                .spawn(move || run_ssip_worker(stream, rx, tracker))
                .map_err(|e| format!("启动 SSIP 线程失败: {e}"))?;
            *guard = Some(tx.clone());
            Ok(tx)
        }

        fn speak_spd_say(&self, token: u64, args: NormalizedSpeakArgs) -> Result<(), String> {
            self.stop_fallback_child();
            let mut cmd = Command::new("spd-say");
            cmd.arg("-w")
                .arg("-r")
                .arg(ssip_proto::map_rate(args.rate).to_string())
                .arg("-p")
                .arg(ssip_proto::map_pitch(args.pitch).to_string())
                .arg("-i")
                .arg(ssip_proto::map_volume(args.volume).to_string());
            if let Some(voice) = args.voice_id.as_deref() {
                cmd.arg("-y").arg(ssip_proto::sanitize_param(voice));
            }
            cmd.arg("--")
                .arg(&args.text)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());

            let child = cmd
                .spawn()
                .map_err(|e| format!("启动 spd-say 失败: {e}"))?;
            {
                let mut guard = self
                    .fallback_child
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                *guard = Some((token, child));
            }
            self.tracker.emit_start(token);
            let tracker = self.tracker.clone();
            let fallback_child = Arc::clone(&self.fallback_child);
            std::thread::Builder::new()
                .name("homura-tts-spd-wait".into())
                .spawn(move || loop {
                    let poll = {
                        let mut guard = fallback_child.lock().unwrap_or_else(|e| e.into_inner());
                        match guard.as_mut() {
                            Some((active_token, child)) if *active_token == token => {
                                match child.try_wait() {
                                    Ok(Some(status)) => {
                                        let _ = guard.take();
                                        Some(Ok(status))
                                    }
                                    Ok(None) => None,
                                    Err(e) => {
                                        let _ = guard.take();
                                        Some(Err(e))
                                    }
                                }
                            }
                            _ => {
                                tracker.emit_terminal(token, "cancel", None);
                                return;
                            }
                        }
                    };
                    match poll {
                        Some(Ok(status)) if status.success() => {
                            tracker.emit_terminal(token, "end", None);
                            return;
                        }
                        Some(Ok(_)) => {
                            tracker.emit_terminal(token, "cancel", None);
                            return;
                        }
                        Some(Err(e)) => {
                            tracker.emit_terminal(
                                token,
                                "error",
                                Some(format!("spd-say 等待失败: {e}")),
                            );
                            return;
                        }
                        None => std::thread::sleep(Duration::from_millis(50)),
                    }
                })
                .map_err(|e| format!("启动 spd-say 监听线程失败: {e}"))?;
            Ok(())
        }

        pub(super) fn speak(
            &self,
            args: NormalizedSpeakArgs,
            sink: EventSink,
        ) -> Result<(), String> {
            let token = self.tracker.begin(args.utterance_id.clone(), sink);
            if let Ok(tx) = self.ensure_ssip_worker() {
                if tx
                    .send(SsipCmd::Speak {
                        token,
                        args: args.clone(),
                    })
                    .is_ok()
                {
                    return Ok(());
                }
                // 线程已退出，清理后尝试回退
                let mut guard = self.ssip_tx.lock().unwrap_or_else(|e| e.into_inner());
                *guard = None;
            }
            if has_spd_say() {
                return self.speak_spd_say(token, args);
            }
            let err = "未检测到 speech-dispatcher 或 spd-say".to_string();
            self.tracker
                .emit_terminal(token, "error", Some(err.clone()));
            Err(err)
        }

        pub(super) fn pause(&self) -> Result<(), String> {
            let guard = self.ssip_tx.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(tx) = guard.as_ref() {
                return tx
                    .send(SsipCmd::Pause)
                    .map_err(|_| "SSIP 线程已退出".to_string());
            }
            Err("当前 Linux TTS 后端不支持暂停".into())
        }

        pub(super) fn resume(&self) -> Result<(), String> {
            let guard = self.ssip_tx.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(tx) = guard.as_ref() {
                return tx
                    .send(SsipCmd::Resume)
                    .map_err(|_| "SSIP 线程已退出".to_string());
            }
            Err("当前 Linux TTS 后端不支持恢复".into())
        }

        pub(super) fn stop(&self) -> Result<(), String> {
            self.tracker.cancel_active();
            let guard = self.ssip_tx.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(tx) = guard.as_ref() {
                let _ = tx.send(SsipCmd::Stop);
            }
            drop(guard);
            self.stop_fallback_child();
            Ok(())
        }

        pub(super) fn stop_all(&self) {
            let _ = self.stop();
        }
    }

    fn run_ssip_worker(stream: Box<dyn ReadWrite>, rx: mpsc::Receiver<SsipCmd>, tracker: UtteranceTracker) {
        let mut reader = BufReader::new(stream);
        let mut active_token: Option<u64> = None;

        // 借用同一底层 stream 的拆分写法：使用单独读写包装
        let _ = ssip_send_line(reader.get_mut(), "SET SELF CLIENT_NAME \"homura:tts:main\"");
        let _ = drain_response(&mut reader, &tracker, &mut active_token);
        let _ = ssip_send_line(reader.get_mut(), "SET SELF NOTIFICATION ALL ON");
        let _ = drain_response(&mut reader, &tracker, &mut active_token);

        loop {
            // 先处理所有待执行的控制指令
            let cmd = match rx.recv_timeout(Duration::from_millis(40)) {
                Ok(cmd) => Some(cmd),
                Err(mpsc::RecvTimeoutError::Timeout) => None,
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            };

            if let Some(cmd) = cmd {
                match cmd {
                    SsipCmd::Speak { token, args } => {
                        let _ = ssip_send_line(reader.get_mut(), "CANCEL self");
                        let _ = drain_response(&mut reader, &tracker, &mut active_token);

                        let _ = ssip_send_line(
                            reader.get_mut(),
                            &format!("SET SELF RATE {}", ssip_proto::map_rate(args.rate)),
                        );
                        let _ = drain_response(&mut reader, &tracker, &mut active_token);
                        let _ = ssip_send_line(
                            reader.get_mut(),
                            &format!("SET SELF PITCH {}", ssip_proto::map_pitch(args.pitch)),
                        );
                        let _ = drain_response(&mut reader, &tracker, &mut active_token);
                        let _ = ssip_send_line(
                            reader.get_mut(),
                            &format!("SET SELF VOLUME {}", ssip_proto::map_volume(args.volume)),
                        );
                        let _ = drain_response(&mut reader, &tracker, &mut active_token);
                        if let Some(voice) = args.voice_id.as_deref() {
                            let safe = ssip_proto::sanitize_param(voice);
                            if !safe.is_empty() {
                                let _ = ssip_send_line(
                                    reader.get_mut(),
                                    &format!("SET SELF SYNTHESIS_VOICE {safe}"),
                                );
                                let _ = drain_response(&mut reader, &tracker, &mut active_token);
                            }
                        }

                        // 在旧句取消与参数设置完成后再绑定新 token，防止迟到的 703 误杀新句
                        active_token = Some(token);
                        if ssip_send_line(reader.get_mut(), "SPEAK").is_err() {
                            tracker.emit_terminal(
                                token,
                                "error",
                                Some("发送 SPEAK 指令失败".into()),
                            );
                            break;
                        }
                        let _ = drain_response(&mut reader, &tracker, &mut active_token);
                        let payload = format!("{}\r\n.", ssip_proto::escape_text(&args.text));
                        if ssip_send_line(reader.get_mut(), &payload).is_err() {
                            tracker.emit_terminal(
                                token,
                                "error",
                                Some("发送 SSIP 朗读文本失败".into()),
                            );
                            break;
                        }
                        let _ = drain_response(&mut reader, &tracker, &mut active_token);
                    }
                    SsipCmd::Pause => {
                        let _ = ssip_send_line(reader.get_mut(), "PAUSE self");
                        let _ = drain_response(&mut reader, &tracker, &mut active_token);
                    }
                    SsipCmd::Resume => {
                        let _ = ssip_send_line(reader.get_mut(), "RESUME self");
                        let _ = drain_response(&mut reader, &tracker, &mut active_token);
                    }
                    SsipCmd::Stop => {
                        let _ = ssip_send_line(reader.get_mut(), "CANCEL self");
                        let _ = drain_response(&mut reader, &tracker, &mut active_token);
                        active_token = None;
                    }
                }
            }

            // 读取异步 SSIP 通知（701 BEGIN / 702 END / 703 CANCEL）
            poll_events(&mut reader, &tracker, &mut active_token);
        }
    }

    fn ssip_send_line(writer: &mut impl Write, line: &str) -> std::io::Result<()> {
        writer.write_all(line.as_bytes())?;
        writer.write_all(b"\r\n")?;
        writer.flush()
    }

    fn handle_event_code(code: u16, tracker: &UtteranceTracker, active_token: &mut Option<u64>) {
        if let (Some(token), Some(ev)) = (*active_token, ssip_proto::parse_event_code(code)) {
            match ev {
                "start" => tracker.emit_start(token),
                "end" => {
                    tracker.emit_terminal(token, "end", None);
                    *active_token = None;
                }
                "cancel" => {
                    tracker.emit_terminal(token, "cancel", None);
                    *active_token = None;
                }
                _ => {}
            }
        }
    }

    fn drain_response(
        reader: &mut BufReader<impl Read>,
        tracker: &UtteranceTracker,
        active_token: &mut Option<u64>,
    ) -> Option<u16> {
        loop {
            let mut raw = String::new();
            match reader.read_line(&mut raw) {
                Ok(0) => return None,
                Ok(_) => {
                    let Some((code, more, _)) = ssip_proto::parse_response_line(&raw) else {
                        continue;
                    };
                    if (700..=799).contains(&code) {
                        handle_event_code(code, tracker, active_token);
                        continue;
                    }
                    if !more {
                        return Some(code);
                    }
                }
                Err(e)
                    if e.kind() == std::io::ErrorKind::WouldBlock
                        || e.kind() == std::io::ErrorKind::TimedOut =>
                {
                    return None;
                }
                Err(_) => return None,
            }
        }
    }

    fn poll_events(
        reader: &mut BufReader<impl Read>,
        tracker: &UtteranceTracker,
        active_token: &mut Option<u64>,
    ) {
        loop {
            let mut raw = String::new();
            match reader.read_line(&mut raw) {
                Ok(0) => break,
                Ok(_) => {
                    if let Some((code, _, _)) = ssip_proto::parse_response_line(&raw) {
                        if (700..=799).contains(&code) {
                            handle_event_code(code, tracker, active_token);
                        }
                    }
                }
                Err(_) => break,
            }
        }
    }

    pub(super) async fn capabilities() -> TtsNativeCapabilities {
        tauri::async_runtime::spawn_blocking(|| {
            if connect_ssip().is_ok() {
                return TtsNativeCapabilities {
                    supported: true,
                    backend: "speech-dispatcher".to_string(),
                    supports_pitch: true,
                    supports_pause: true,
                };
            }
            if has_spd_say() {
                return TtsNativeCapabilities {
                    supported: true,
                    backend: "spd-say".to_string(),
                    supports_pitch: true,
                    supports_pause: false,
                };
            }
            TtsNativeCapabilities {
                supported: false,
                backend: "unsupported".to_string(),
                supports_pitch: false,
                supports_pause: false,
            }
        })
        .await
        .unwrap_or(TtsNativeCapabilities {
            supported: false,
            backend: "unsupported".to_string(),
            supports_pitch: false,
            supports_pause: false,
        })
    }

    pub(super) async fn list_voices() -> Vec<TtsNativeVoice> {
        tauri::async_runtime::spawn_blocking(|| {
            let Ok(stream) = connect_ssip() else {
                return Vec::new();
            };
            let mut reader = BufReader::new(stream);
            if ssip_send_line(reader.get_mut(), "LIST SYNTHESIS_VOICES").is_err() {
                return Vec::new();
            }
            let mut voices = Vec::new();
            for _ in 0..512 {
                let mut raw = String::new();
                match reader.read_line(&mut raw) {
                    Ok(0) => break,
                    Ok(_) => {
                        let Some((code, more, text)) = ssip_proto::parse_response_line(&raw) else {
                            continue;
                        };
                        if (700..=799).contains(&code) {
                            continue;
                        }
                        if more && code == 249 {
                            if let Some(voice) = ssip_proto::parse_voice_entry(text) {
                                voices.push(voice);
                            }
                        }
                        if !more {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            voices
        })
        .await
        .unwrap_or_default()
    }
}

// ---------------------------------------------------------------------------
// Android 及其他平台：返回 unsupported（Android 原生走 android-tts 插件）
// ---------------------------------------------------------------------------

#[cfg(any(
    target_os = "android",
    not(any(target_os = "macos", target_os = "windows", unix))
))]
mod platform {
    use super::*;

    #[derive(Default)]
    pub(super) struct Backend;

    impl Backend {
        pub(super) fn speak(
            &self,
            _args: NormalizedSpeakArgs,
            _sink: EventSink,
        ) -> Result<(), String> {
            Err("当前平台不支持桌面原生 TTS".into())
        }

        pub(super) fn pause(&self) -> Result<(), String> {
            Err("当前平台不支持桌面原生 TTS".into())
        }

        pub(super) fn resume(&self) -> Result<(), String> {
            Err("当前平台不支持桌面原生 TTS".into())
        }

        pub(super) fn stop(&self) -> Result<(), String> {
            Ok(())
        }

        pub(super) fn stop_all(&self) {}
    }

    pub(super) async fn capabilities() -> TtsNativeCapabilities {
        TtsNativeCapabilities {
            supported: false,
            backend: "unsupported".to_string(),
            supports_pitch: false,
            supports_pause: false,
        }
    }

    pub(super) async fn list_voices() -> Vec<TtsNativeVoice> {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_clamps_speak_args() {
        assert!(validate_and_normalize(TtsNativeSpeakArgs {
            utterance_id: "   ".into(),
            text: "你好".into(),
            voice_id: None,
            rate: 1.0,
            pitch: 1.0,
            volume: 1.0,
        })
        .is_err());

        assert!(validate_and_normalize(TtsNativeSpeakArgs {
            utterance_id: "u1".into(),
            text: " \n\t ".into(),
            voice_id: None,
            rate: 1.0,
            pitch: 1.0,
            volume: 1.0,
        })
        .is_err());

        let ok = validate_and_normalize(TtsNativeSpeakArgs {
            utterance_id: " u1 ".into(),
            text: "朗读测试".into(),
            voice_id: Some("  ".into()),
            rate: 9.0,
            pitch: f32::NAN,
            volume: -2.0,
        })
        .unwrap();
        assert_eq!(ok.utterance_id, "u1");
        assert_eq!(ok.voice_id, None);
        assert_eq!(ok.rate, 3.0);
        assert_eq!(ok.pitch, 1.0);
        assert_eq!(ok.volume, 0.0);
    }

    #[test]
    fn tracker_cancels_previous_and_ignores_stale_end() {
        let events = Arc::new(Mutex::new(Vec::<TtsNativeEvent>::new()));
        let make_sink = |tag: &'static str| {
            let events = Arc::clone(&events);
            let sink: EventSink = Arc::new(move |mut ev| {
                ev.message = Some(format!("{tag}:{}", ev.message.unwrap_or_default()));
                events.lock().unwrap().push(ev);
            });
            sink
        };

        let tracker = UtteranceTracker::default();
        let t1 = tracker.begin("u1".into(), make_sink("s1"));
        tracker.emit_start(t1);
        let t2 = tracker.begin("u2".into(), make_sink("s2"));
        // 旧句迟到的 end 必须被忽略
        tracker.emit_terminal(t1, "end", None);
        tracker.emit_start(t2);
        tracker.emit_terminal(t2, "end", None);
        // 重复 end 忽略
        tracker.emit_terminal(t2, "end", None);

        let recorded = events.lock().unwrap().clone();
        assert_eq!(recorded.len(), 4);
        assert_eq!(recorded[0].event, "start");
        assert_eq!(recorded[0].utterance_id, "u1");
        assert_eq!(recorded[1].event, "cancel");
        assert_eq!(recorded[1].utterance_id, "u1");
        assert_eq!(recorded[2].event, "start");
        assert_eq!(recorded[2].utterance_id, "u2");
        assert_eq!(recorded[3].event, "end");
        assert_eq!(recorded[3].utterance_id, "u2");
    }

    #[test]
    fn maps_rates_and_volumes_monotonically() {
        let av_slow = map_av_speech_rate(0.5, 0.0, 0.5, 1.0);
        let av_norm = map_av_speech_rate(1.0, 0.0, 0.5, 1.0);
        let av_fast = map_av_speech_rate(2.0, 0.0, 0.5, 1.0);
        let av_max = map_av_speech_rate(3.0, 0.0, 0.5, 1.0);
        assert!(av_slow > 0.0 && av_slow < av_norm);
        assert!((av_norm - 0.5).abs() < 1e-6);
        assert!(av_fast > av_norm && av_fast < av_max);
        assert!(av_max <= 1.0);

        assert_eq!(map_sapi_rate(0.5), -5);
        assert_eq!(map_sapi_rate(1.0), 0);
        assert_eq!(map_sapi_rate(2.0), 5);
        assert_eq!(map_sapi_rate(3.0), 10);
        assert_eq!(map_sapi_volume(0.0), 0);
        assert_eq!(map_sapi_volume(0.5), 50);
        assert_eq!(map_sapi_volume(1.0), 100);
    }

    #[test]
    fn ssip_protocol_escaping_and_parsing() {
        assert_eq!(ssip_proto::escape_text("hello\n.world\r\n..end"), "hello\r\n..world\r\n...end");
        assert_eq!(ssip_proto::sanitize_param("voice\r\nQUIT\0"), "voiceQUIT");
        assert_eq!(ssip_proto::map_rate(0.5), -50);
        assert_eq!(ssip_proto::map_rate(1.0), 0);
        assert_eq!(ssip_proto::map_rate(3.0), 100);
        assert_eq!(ssip_proto::map_pitch(0.5), -50);
        assert_eq!(ssip_proto::map_pitch(1.0), 0);
        assert_eq!(ssip_proto::map_pitch(2.0), 100);
        assert_eq!(ssip_proto::map_volume(0.0), -100);
        assert_eq!(ssip_proto::map_volume(1.0), 100);

        assert_eq!(
            ssip_proto::parse_response_line("249-alice\ten\tnone\r\n"),
            Some((249, true, "alice\ten\tnone"))
        );
        assert_eq!(
            ssip_proto::parse_response_line("249 OK VOICE LIST SENT\r\n"),
            Some((249, false, "OK VOICE LIST SENT"))
        );
        assert_eq!(ssip_proto::parse_event_code(701), Some("start"));
        assert_eq!(ssip_proto::parse_event_code(702), Some("end"));
        assert_eq!(ssip_proto::parse_event_code(703), Some("cancel"));
        assert_eq!(ssip_proto::parse_event_code(704), None);

        let voice = ssip_proto::parse_voice_entry("Mei\tzh-CN\tnone").unwrap();
        assert_eq!(voice.id, "Mei");
        assert_eq!(voice.lang, "zh-CN");
        assert!(voice.local);

        assert_eq!(
            ssip_proto::parse_address("unix_socket:/run/user/1000/speechd.sock"),
            Some(ssip_proto::SsipAddress::Unix(
                "/run/user/1000/speechd.sock".into()
            ))
        );
        assert_eq!(
            ssip_proto::parse_address("inet_socket:[::1]:6560"),
            Some(ssip_proto::SsipAddress::Tcp("::1".into(), 6560))
        );
        assert_eq!(
            ssip_proto::parse_address("inet_socket:127.0.0.1:7000"),
            Some(ssip_proto::SsipAddress::Tcp("127.0.0.1".into(), 7000))
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_avspeech_runtime_probe() {
        let caps = tauri::async_runtime::block_on(platform::capabilities());
        assert_eq!(caps.backend, if caps.supported { "macos-avspeech" } else { "unsupported" });
        if caps.supported {
            let (min, def, max) = platform::speech_rate_bounds();
            assert!(min < max && min <= def && def <= max);
            let voices = tauri::async_runtime::block_on(platform::list_voices());
            // AVSpeechSynthesisVoice::speechVoices 在 macOS 上不应崩溃且返回合法条目
            assert!(voices.iter().all(|v| !v.id.is_empty()));
        }
    }
}
