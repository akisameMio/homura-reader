<template>
  <span
    class="tts-provider-badge"
    :class="[`is-${size}`, `is-type-${type}`, { 'is-selected': selected }]"
    aria-hidden="true"
  >
    <!-- Gemini：Google 官方四色渐变形星芒 -->
    <svg v-if="type === 'gemini'" class="tts-badge-svg" viewBox="0 0 24 24">
      <defs>
        <linearGradient :id="`tts-g-gemini-0-${uid}`" x1="7" y1="15.5" x2="11" y2="12" gradientUnits="userSpaceOnUse">
          <stop stop-color="#08B962" />
          <stop offset="1" stop-color="#08B962" stop-opacity="0" />
        </linearGradient>
        <linearGradient :id="`tts-g-gemini-1-${uid}`" x1="8" y1="5.5" x2="11.5" y2="11" gradientUnits="userSpaceOnUse">
          <stop stop-color="#F94543" />
          <stop offset="1" stop-color="#F94543" stop-opacity="0" />
        </linearGradient>
        <linearGradient :id="`tts-g-gemini-2-${uid}`" x1="3.5" y1="13.5" x2="17.5" y2="12" gradientUnits="userSpaceOnUse">
          <stop stop-color="#FABC12" />
          <stop offset="0.46" stop-color="#FABC12" stop-opacity="0" />
        </linearGradient>
      </defs>
      <path fill="#3186FF" d="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z" />
      <path :fill="`url(#tts-g-gemini-0-${uid})`" d="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z" />
      <path :fill="`url(#tts-g-gemini-1-${uid})`" d="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z" />
      <path :fill="`url(#tts-g-gemini-2-${uid})`" d="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z" />
    </svg>

    <!-- OpenAI：官方六瓣交织花结 -->
    <svg v-else-if="type === 'openai'" class="tts-badge-svg" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd">
      <path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z" />
    </svg>

    <!-- Fish Audio：官方声波小鱼 -->
    <svg v-else-if="type === 'fish-audio'" class="tts-badge-svg tts-badge-wide" viewBox="0 0 24 24" fill-rule="evenodd">
      <defs>
        <linearGradient :id="`tts-g-fish-${uid}`" x1="0" y1="8" x2="24" y2="16" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#06B6D4" />
          <stop offset="100%" stop-color="#2563EB" />
        </linearGradient>
      </defs>
      <path :fill="`url(#tts-g-fish-${uid})`" opacity="0.35" d="M23.556 12.189c.244 0 .444.126.444.28v.951c0 .154-.2.28-.444.28s-.444-.126-.444-.28v-.952c0-.153.2-.279.444-.279zm-1.764.372c.244 0 .444.126.444.28v2.095c0 .153-.2.279-.444.279-.245 0-.444-.126-.444-.28V12.84c0-.153.2-.28.444-.28zm-1.765.434c.244 0 .444.125.444.279v2.355c0 .154-.2.28-.444.28s-.444-.126-.444-.28v-2.355c0-.154.2-.28.444-.28zm-1.764.359c.244 0 .444.125.444.279v2.33c0 .153-.2.279-.444.279s-.444-.126-.444-.28v-2.33c0-.153.2-.278.444-.278zm-1.765.316c.245 0 .444.126.444.28v2.017c0 .154-.2.28-.444.28s-.444-.126-.444-.28V13.95c0-.154.2-.28.444-.28zm-1.755 1.287c.244 0 .444.125.444.28v.64c0 .153-.2.278-.444.278s-.444-.125-.444-.279v-.64c0-.154.2-.28.444-.28z" />
      <path :fill="`url(#tts-g-fish-${uid})`" d="M23.556 9.63c.244 0 .444.125.444.279v1.575c0 .154-.2.28-.444.28s-.444-.126-.444-.28V9.909c0-.154.2-.28.444-.28zm-1.764-1.058c.244 0 .444.125.444.28v2.81c0 .153-.2.278-.444.278-.245 0-.444-.125-.444-.279v-2.81c0-.154.2-.28.444-.28zm-1.765-.398c.244 0 .444.126.444.28v3.667c0 .153-.2.28-.444.28s-.444-.127-.444-.28V8.453c0-.153.2-.28.444-.28zM18.263 8c.244 0 .444.126.444.28v4.29c0 .154-.2.28-.444.28s-.444-.126-.444-.28V8.28c0-.154.2-.28.444-.28zm-1.765.109c.245 0 .444.126.444.28v4.355c0 .154-.2.28-.444.28s-.444-.126-.444-.28V8.388c0-.153.2-.28.444-.28zm-1.755.273c.244 0 .444.125.444.28v5.434c0 .153-.2.28-.444.28s-.444-.126-.444-.28V8.66c0-.154.2-.28.444-.28zm-1.801.463c.244 0 .444.125.444.279v6.162c0 .154-.2.28-.444.28s-.444-.126-.444-.28V9.124c0-.154.2-.28.444-.28zm-1.764.784c.244 0 .444.126.444.28v5.928c0 .154-.2.28-.444.28-.245 0-.444-.126-.444-.28V9.909c0-.154.2-.28.444-.28zm-1.765 1.022c.245 0 .444.126.444.28v5.161c0 .154-.2.28-.444.28s-.444-.126-.444-.28V10.93c0-.154.2-.28.444-.28zm-1.764.706c.244 0 .444.126.444.28v5.084c0 .153-.2.279-.444.279s-.444-.126-.444-.28v-5.083c0-.154.2-.28.444-.28zm-1.756.585c.245 0 .444.126.444.28v2.705c0 .154-.2.28-.444.28s-.444-.126-.444-.28v-2.706c0-.153.2-.279.444-.279zM4.076 9.304c.244 0 .444.126.444.28v3.771c0 .154-.2.28-.444.28s-.444-.126-.444-.28V9.584c0-.154.2-.28.444-.28zm-1.814.247c.244 0 .443.126.443.28v1.16c0 .153-.2.279-.443.279-.245 0-.444-.126-.444-.28V9.83c0-.153.2-.279.444-.279zM.444 9.395c.244 0 .444.126.444.28v.523c0 .153-.2.279-.444.279S0 10.351 0 10.197v-.522c0-.154.2-.28.444-.28zm5.45-.442c.244 0 .443.126.443.28v.392c0 .154-.2.28-.444.28s-.444-.126-.444-.28v-.393c0-.154.2-.28.444-.28z" />
    </svg>

    <!-- 火山引擎：官方青蓝几何山峰 -->
    <svg v-else-if="type === 'volcengine'" class="tts-badge-svg" viewBox="0 0 24 24">
      <path fill="#00E5E5" d="M19.44 10.153l-2.936 11.586a.215.215 0 00.214.261h5.87a.215.215 0 00.214-.261l-2.95-11.586a.214.214 0 00-.412 0zM3.28 12.778l-2.275 8.96A.214.214 0 001.22 22h4.532a.212.212 0 00.214-.165.214.214 0 000-.097l-2.276-8.96a.214.214 0 00-.41 0z" />
      <path fill="#006EFF" d="M7.29 5.359L3.148 21.738a.215.215 0 00.203.261h8.29a.214.214 0 00.215-.261L7.7 5.358a.214.214 0 00-.41 0z" />
      <path fill="#006EFF" d="M14.44.15a.214.214 0 00-.41 0L8.366 21.739a.214.214 0 00.214.261H19.9a.216.216 0 00.171-.078.214.214 0 00.044-.183L14.439.15z" />
      <path fill="#00E5E5" d="M10.278 7.741L6.685 21.736a.214.214 0 00.214.264h7.17a.215.215 0 00.214-.264L10.688 7.741a.214.214 0 00-.41 0z" />
    </svg>

    <!-- 自定义 HTTP：主题双色代码括号 -->
    <svg v-else-if="type === 'custom'" class="tts-badge-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
      <path d="M8 9l-3 3 3 3" />
      <path d="M16 9l3 3-3 3" />
      <path d="M13.6 6.8l-3.2 10.4" opacity="0.72" />
    </svg>

    <!-- ElevenLabs：官方双竖杠 -->
    <svg v-else-if="type === 'elevenlabs'" class="tts-badge-svg tts-badge-compact" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd">
      <path d="M5 0h5v24H5V0zM14 0h5v24h-5V0z" />
    </svg>

    <!-- Step 阶跃星辰：官方星跃阶梯 -->
    <svg v-else-if="type === 'step'" class="tts-badge-svg" viewBox="0 0 24 24">
      <defs>
        <linearGradient :id="`tts-g-step-${uid}`" x1="1.646" y1="1.916" x2="18.342" y2="22.091" gradientUnits="userSpaceOnUse">
          <stop stop-color="#01A9FF" />
          <stop offset="1" stop-color="#0160FF" />
        </linearGradient>
      </defs>
      <path :fill="`url(#tts-g-step-${uid})`" fill-rule="evenodd" d="M22.012 0h1.032v.927H24v.968h-.956V3.78h-1.032V1.896h-1.878v-.97h1.878V0zM2.6 12.371V1.87h.969v10.502h-.97zm10.423.66h10.95v.918h-6.208v9.579h-4.742V13.03zM5.629 3.333v12.356H0v4.51h10.386V8L20.859 8l-.003-4.668-15.227.001z" />
    </svg>

    <!-- MiniMax：官方粉红-橙红渐变连续声波 -->
    <svg v-else-if="type === 'minimax'" class="tts-badge-svg" viewBox="0 0 24 24">
      <defs>
        <linearGradient :id="`tts-g-minimax-${uid}`" x1="0%" y1="50.057%" x2="100.182%" y2="50.057%">
          <stop offset="0%" stop-color="#E2167E" />
          <stop offset="100%" stop-color="#FE603C" />
        </linearGradient>
      </defs>
      <path :fill="`url(#tts-g-minimax-${uid})`" fill-rule="nonzero" d="M16.278 2c1.156 0 2.093.927 2.093 2.07v12.501a.74.74 0 00.744.709.74.74 0 00.743-.709V9.099a2.06 2.06 0 012.071-2.049A2.06 2.06 0 0124 9.1v6.561a.649.649 0 01-.652.645.649.649 0 01-.653-.645V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v7.472a2.037 2.037 0 01-2.048 2.026 2.037 2.037 0 01-2.048-2.026v-12.5a.785.785 0 00-.788-.753.785.785 0 00-.789.752l-.001 15.904A2.037 2.037 0 0113.441 22a2.037 2.037 0 01-2.048-2.026V18.04c0-.356.292-.645.652-.645.36 0 .652.289.652.645v1.934c0 .263.142.506.372.638.23.131.514.131.744 0a.734.734 0 00.372-.638V4.07c0-1.143.937-2.07 2.093-2.07zm-5.674 0c1.156 0 2.093.927 2.093 2.07v11.523a.648.648 0 01-.652.645.648.648 0 01-.652-.645V4.07a.785.785 0 00-.789-.78.785.785 0 00-.789.78v14.013a2.06 2.06 0 01-2.07 2.048 2.06 2.06 0 01-2.071-2.048V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v3.8a2.06 2.06 0 01-2.071 2.049A2.06 2.06 0 010 12.9v-1.378c0-.357.292-.646.652-.646.36 0 .653.29.653.646V12.9c0 .418.343.757.766.757s.766-.339.766-.757V9.099a2.06 2.06 0 012.07-2.048 2.06 2.06 0 012.071 2.048v8.984c0 .419.343.758.767.758.423 0 .766-.339.766-.758V4.07c0-1.143.937-2.07 2.093-2.07z" />
    </svg>

    <!-- Qwen 通义千问 / 本地 Qwen3-TTS：官方六边形交错标 -->
    <svg v-else-if="type === 'qwen' || type === 'local-qwen3'" class="tts-badge-svg" viewBox="0 0 24 24">
      <path :fill="type === 'local-qwen3' ? 'currentColor' : '#082DFF'" d="M19.713 2.825h-5.907c0-.251-.066-.503-.196-.728L12.819.728A1.46 1.46 0 0 0 11.559 0h-1.58c-.52 0-1 .275-1.26.728l-2.42 4.19a1.45 1.45 0 0 0 0 1.453l.791 1.37c.26.448.74.727 1.26.727h11.36c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-.79-1.37a1.46 1.46 0 0 0-1.26-.728zM.195 9.905l2.951 5.115a1.46 1.46 0 0 0-.531.531l-.791 1.37a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h4.84c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451L5.086 7.083a1.46 1.46 0 0 0-1.26-.728h-1.58c-.52 0-1 .276-1.26.728l-.79 1.37a1.45 1.45 0 0 0 0 1.452m15.888 13.367 2.951-5.115c.217.125.469.196.728.196h1.582c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-2.42-4.191a1.46 1.46 0 0 0-1.259-.728h-1.582c-.52 0-1 .276-1.259.728l-5.678 9.838a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h1.582c.52 0 1-.275 1.26-.728z" />
    </svg>

    <!-- 谷歌翻译：官方 Google Translate 矢量标 -->
    <svg v-else-if="type === 'google-translate'" class="tts-badge-svg" viewBox="0 0 24 24">
      <path fill="#4285F4" d="M22.401 4.818h-9.927L10.927 0H1.599C.72 0 .002.719.002 1.599v16.275c0 .878.72 1.597 1.597 1.597h10L13.072 24H22.4c.878 0 1.597-.707 1.597-1.572V6.39c0-.865-.72-1.572-1.597-1.572zm-15.66 8.68c-2.07 0-3.75-1.68-3.75-3.75 0-2.07 1.68-3.75 3.75-3.75 1.012 0 1.86.375 2.512.976l-.99.952a2.194 2.194 0 0 0-1.522-.584c-1.305 0-2.363 1.08-2.363 2.409S5.436 12.16 6.74 12.16c1.507 0 2.13-1.08 2.19-1.808l-2.188-.002V9.066h3.51c.05.23.09.457.09.764 0 2.147-1.434 3.669-3.602 3.669zm16.757 8.93c0 .59-.492 1.072-1.097 1.072h-8.875l3.649-4.03h.005l-.74-2.302.006-.005s.568-.488 1.277-1.24c.712.771 1.63 1.699 2.818 2.805l.771-.772c-1.272-1.154-2.204-2.07-2.89-2.805.919-1.087 1.852-2.455 2.049-3.707h2.034v.002h.002v-.94h-4.532v-1.52h-1.471v1.52H14.3l-1.672-5.21.006.022h9.767c.605 0 1.097.48 1.097 1.072v16.038zm-6.484-7.311c-.536.548-.943.873-.943.873l-.008.004-1.46-4.548h4.764c-.307 1.084-.988 2.108-1.651 2.904-1.176-1.392-1.18-1.844-1.18-1.844h-1.222s.05.678 1.7 2.61z" />
    </svg>

    <!-- 微软 Azure：官方四层渐变折纸 A -->
    <svg v-else-if="type === 'azure'" class="tts-badge-svg" viewBox="0 0 24 24">
      <defs>
        <linearGradient :id="`tts-g-azure-0-${uid}`" x1="8.247" y1="1.626" x2="1.002" y2="23.03" gradientUnits="userSpaceOnUse">
          <stop stop-color="#114A8B" />
          <stop offset="1" stop-color="#0669BC" />
        </linearGradient>
        <linearGradient :id="`tts-g-azure-1-${uid}`" x1="14.042" y1="15.302" x2="12.324" y2="15.888" gradientUnits="userSpaceOnUse">
          <stop stop-opacity="0.3" />
          <stop offset="0.071" stop-opacity="0.2" />
          <stop offset="0.321" stop-opacity="0.1" />
          <stop offset="0.623" stop-opacity="0.05" />
          <stop offset="1" stop-opacity="0" />
        </linearGradient>
        <linearGradient :id="`tts-g-azure-2-${uid}`" x1="12.841" y1="1.626" x2="20.793" y2="22.814" gradientUnits="userSpaceOnUse">
          <stop stop-color="#3CCBF4" />
          <stop offset="1" stop-color="#2892DF" />
        </linearGradient>
      </defs>
      <path :fill="`url(#tts-g-azure-0-${uid})`" d="M7.242 1.613A1.11 1.11 0 018.295.857h6.977L8.03 22.316a1.11 1.11 0 01-1.052.755h-5.43a1.11 1.11 0 01-1.053-1.466L7.242 1.613z" />
      <path fill="#0078D4" d="M18.397 15.296H7.4a.51.51 0 00-.347.882l7.066 6.595c.206.192.477.298.758.298h6.226l-2.706-7.775z" />
      <path :fill="`url(#tts-g-azure-1-${uid})`" d="M15.272.857H7.497L0 23.071h7.775l1.596-4.73 5.068 4.73h6.665l-2.707-7.775h-7.998L15.272.857z" />
      <path :fill="`url(#tts-g-azure-2-${uid})`" d="M17.193 1.613a1.11 1.11 0 00-1.052-.756h-7.81.035c.477 0 .9.304 1.052.756l6.748 19.992a1.11 1.11 0 01-1.052 1.466h-.12 7.895a1.11 1.11 0 001.052-1.466L17.193 1.613z" />
    </svg>

    <!-- 谷歌 Cloud：官方四色拼接云 -->
    <svg v-else-if="type === 'google-cloud'" class="tts-badge-svg tts-badge-wide" viewBox="0 0 24 24">
      <path fill="#EA4335" d="M15.961 7.327l2.086-2.086.14-.879C14.384.905 8.34 1.297 4.913 5.18A9.643 9.643 0 002.88 8.991l.747-.105 4.172-.688.322-.33c1.856-2.038 4.994-2.312 7.137-.578l.703.037z" />
      <path fill="#4285F4" d="M21.02 8.93a9.399 9.399 0 00-2.834-4.568L15.258 7.29a5.204 5.204 0 011.91 4.129v.52a2.606 2.606 0 012.607 2.605c0 1.44-1.167 2.577-2.606 2.577h-5.22l-.512.556v3.126l.513.49h5.219c3.743.03 6.802-2.952 6.83-6.695a6.778 6.778 0 00-2.98-5.668z" />
      <path fill="#34A853" d="M6.738 21.293h5.212v-4.172H6.738c-.371 0-.731-.08-1.069-.234l-.74.227-2.1 2.086-.183.71a6.763 6.763 0 004.092 1.383z" />
      <path fill="#FBBC05" d="M6.738 7.759A6.778 6.778 0 002.646 19.91l3.023-3.023a2.606 2.606 0 113.448-3.448l3.023-3.023a6.771 6.771 0 00-5.402-2.657z" />
    </svg>

    <!-- GPT-SoVITS：青绿到靛蓝渐变声波 -->
    <svg v-else-if="type === 'gpt-sovits'" class="tts-badge-svg" viewBox="0 0 24 24" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <defs>
        <linearGradient :id="`tts-g-sovits-${uid}`" x1="3" y1="12" x2="21" y2="12" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#10B981" />
          <stop offset="52%" stop-color="#0EA5E9" />
          <stop offset="100%" stop-color="#6366F1" />
        </linearGradient>
      </defs>
      <path :stroke="`url(#tts-g-sovits-${uid})`" d="M3.5 12h2.6l2.1-5.4 3.4 10.8 3.1-8.4 2.5 3H20.5" />
    </svg>

    <!-- 小米 MiMo：官方 Xiaomi MiMo 品牌标（小米活力橙） -->
    <svg v-else-if="type === 'mimo'" class="tts-badge-svg tts-badge-wide" viewBox="0 0 24 24" fill="#FF6900" fill-rule="evenodd">
      <path d="M.958 15.936a.459.459 0 01.459.44v2.729a.46.46 0 01-.918 0v-2.729a.459.459 0 01.459-.44zm4.814-2.035a.46.46 0 01.553.45v4.754a.458.458 0 11-.918 0V15.48L3.74 17.202a.462.462 0 01-.655.016.462.462 0 01-.065-.082L.628 14.67a.459.459 0 01.658-.637l2.124 2.187 2.127-2.188a.46.46 0 01.235-.13zm2.068.004a.46.46 0 01.458.445v4.755a.46.46 0 01-.458.458.459.459 0 01-.458-.458V14.35a.459.459 0 01.458-.445zm1.973 2.014a.46.46 0 01.46.457v2.729a.46.46 0 01-.784.324.46.46 0 01-.134-.324v-2.729a.46.46 0 01.458-.458zm.002-2.045a.458.458 0 01.328.157l2.127 2.19 2.125-2.19a.459.459 0 01.784.318v4.756a.46.46 0 01-.455.458.46.46 0 01-.458-.458V15.48l-1.667 1.723a.46.46 0 01-.65.008l-.005-.005c0-.002-.002-.002-.004-.003l-2.455-2.534a.46.46 0 01-.008-.667.461.461 0 01.338-.128zm6.797 1.206a.46.46 0 01.53.651A1.966 1.966 0 0019.81 18.4a.462.462 0 01.623.18.46.46 0 01-.181.624 2.863 2.863 0 01-1.38.353l-.142-.004a2.88 2.88 0 01-2.393-4.263.461.461 0 01.274-.21zm.864-.931a2.884 2.884 0 013.915 3.914.46.46 0 01-.402.24l-.057-.004a.458.458 0 01-.164-.055.46.46 0 01-.182-.622 1.967 1.967 0 00-2.669-2.67.459.459 0 11-.441-.803zM9.59 6.368c1.481 0 1.696 1.202 1.696 1.654v2.648h-.917v-.432c-.26.346-.792.535-1.36.535-.133 0-1.289-.03-1.384-1.136-.082-.932.675-1.61 2.053-1.61h.691c0-.563-.367-.886-.983-.886-.44.013-.864.174-1.2.458l-.36-.664c.484-.379 1.012-.567 1.764-.567zm4.427.1c1.263 0 2.082.97 2.083 2.15 0 1.181-.824 2.154-2.083 2.154-1.26 0-2.084-.972-2.084-2.152 0-1.18.82-2.153 2.084-2.153zm6.801.015c.68 0 1.202.465 1.197 1.548v2.642H21.1V8.29c0-.312-.002-.98-.63-.98s-.628.667-.628.838v2.524h-.89V8.148c0-.17-.001-.838-.63-.838-.628 0-.628.668-.628.98v2.383h-.917v-4.03h.917V7a1.22 1.22 0 01.947-.516c.398 0 .76.193.982.686a1.321 1.321 0 011.195-.686zm-18.093.872l1.457-1.772H5.32L3.311 8.07l2.14 2.602H4.24L2.725 8.796 1.21 10.672H0L2.138 8.07.13 5.583h1.138l1.458 1.772zm4.149 3.317h-.916V6.644h.916v4.028zm16.99 0h-.916V6.644h.916v4.028zM9.925 8.71c-1.055 0-1.359.412-1.326.742.032.329.324.537.757.537a1.013 1.013 0 001.014-.968l.002-.31h-.447zM14.018 7.3c-.663 0-1.184.487-1.184 1.32 0 .832.52 1.32 1.184 1.32.662 0 1.182-.49 1.182-1.32 0-.832-.52-1.32-1.182-1.32zM6.417 5.001a.568.568 0 01.587.582.588.588 0 01-1.175 0A.57.57 0 016.417 5zm16.991 0a.57.57 0 01.592.582.588.588 0 01-1.174 0 .57.57 0 01.357-.542.572.572 0 01.225-.04z" />
    </svg>

    <!-- DeepSeek：官方深海蓝鲸鱼 -->
    <svg v-else-if="type === 'deepseek'" class="tts-badge-svg tts-badge-wide" viewBox="0 0 24 24">
      <path fill="#4D6BFE" d="M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z" />
    </svg>

    <!-- 系统 TTS：主题柔和双色文字标 -->
    <span v-else class="tts-badge-glyph">{{ monogram }}</span>
  </span>
</template>

<script lang="ts">
let badgeUidSeq = 0;
</script>

<script setup lang="ts">
import { computed } from 'vue';
import { getProviderCatalogItem } from '../services/ttsProviders.ts';
import type { TtsProviderType } from '../services/ttsTypes.ts';

const props = withDefaults(defineProps<{
  type: TtsProviderType;
  selected?: boolean;
  size?: 'sm' | 'md';
}>(), {
  selected: false,
  size: 'md'
});

const uid = ++badgeUidSeq;
const monogram = computed(() => getProviderCatalogItem(props.type).monogram);
</script>

<style scoped>
.tts-provider-badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  background: var(--md-surface-high);
  color: var(--md-on-surface);
  box-sizing: border-box;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 26%, transparent);
}

.tts-provider-badge.is-md {
  width: 44px;
  height: 44px;
}

.tts-provider-badge.is-sm {
  width: 24px;
  height: 24px;
}

/* 品牌浅色柔和衬底（浅色模式） */
.tts-provider-badge.is-type-gemini {
  background: #F4F7FC;
  border-color: color-mix(in oklab, #3186FF 14%, transparent);
}

.tts-provider-badge.is-type-google-cloud,
.tts-provider-badge.is-type-google-translate {
  background: #F4F7FC;
  border-color: color-mix(in oklab, #4285F4 14%, transparent);
}

.tts-provider-badge.is-type-azure {
  background: #EDF6FF;
  border-color: color-mix(in oklab, #0078D4 14%, transparent);
}

.tts-provider-badge.is-type-openai,
.tts-provider-badge.is-type-elevenlabs {
  background: #F3F4F6;
  color: #111827;
  border-color: color-mix(in oklab, #111827 10%, transparent);
}

.tts-provider-badge.is-type-deepseek {
  background: #EEF2FF;
  border-color: color-mix(in oklab, #4D6BFE 14%, transparent);
}

.tts-provider-badge.is-type-qwen {
  background: #EEF1FF;
  border-color: color-mix(in oklab, #082DFF 14%, transparent);
}

.tts-provider-badge.is-type-minimax {
  background: #FFF1F4;
  border-color: color-mix(in oklab, #E2167E 14%, transparent);
}

.tts-provider-badge.is-type-volcengine {
  background: #EDF8FF;
  border-color: color-mix(in oklab, #006EFF 14%, transparent);
}

.tts-provider-badge.is-type-fish-audio {
  background: #ECFAFF;
  border-color: color-mix(in oklab, #06B6D4 14%, transparent);
}

.tts-provider-badge.is-type-step {
  background: #EDF6FF;
  border-color: color-mix(in oklab, #0160FF 14%, transparent);
}

.tts-provider-badge.is-type-gpt-sovits {
  background: #ECFDF5;
  border-color: color-mix(in oklab, #10B981 14%, transparent);
}

.tts-provider-badge.is-type-mimo {
  background: #FFF4EC;
  border-color: color-mix(in oklab, #FF6900 16%, transparent);
}

/* 非商业内置项：跟随当前主题色的柔和双色 */
.tts-provider-badge.is-type-system {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  border-color: color-mix(in oklab, var(--md-primary) 14%, transparent);
}

.tts-provider-badge.is-type-custom {
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  border-color: color-mix(in oklab, var(--md-secondary, var(--md-primary)) 14%, transparent);
}

.tts-provider-badge.is-type-local-kokoro,
.tts-provider-badge.is-type-local-qwen3 {
  background: var(--md-tertiary-container, var(--md-secondary-container));
  color: var(--md-on-tertiary-container, var(--md-on-secondary-container));
  border-color: color-mix(in oklab, var(--md-tertiary, var(--md-primary)) 16%, transparent);
}

/* 深色与纯黑模式：低饱和暗调衬底 + 黑系图标反白高对比 */
html[data-mode="dark"] .tts-provider-badge:not(.is-selected):not(.is-type-system):not(.is-type-custom):not(.is-type-local-kokoro):not(.is-type-local-qwen3) {
  background: color-mix(in oklab, var(--md-surface-high) 86%, var(--md-surface));
  border-color: color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
}

html[data-mode="dark"] .tts-provider-badge.is-type-openai:not(.is-selected),
html[data-mode="dark"] .tts-provider-badge.is-type-elevenlabs:not(.is-selected) {
  background: #222630;
  color: #F8FAFC;
  border-color: color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
}

/* 磨砂玻璃模式 */
html[data-surface-material="frosted"] .tts-provider-badge:not(.is-selected):not(.is-type-system):not(.is-type-custom):not(.is-type-local-kokoro):not(.is-type-local-qwen3) {
  border-color: color-mix(in oklab, var(--md-glass-border) 72%, transparent);
}

/* 紫色选中卡片上：统一纯白高对比圆盘托住彩色品牌图标 */
.tts-provider-badge.is-selected {
  background: #FFFFFF;
  color: var(--md-primary);
  border-color: transparent;
}

.tts-provider-badge.is-selected.is-type-openai,
.tts-provider-badge.is-selected.is-type-elevenlabs {
  color: #111827;
}

.tts-provider-badge.is-selected.is-type-system,
.tts-provider-badge.is-selected.is-type-custom,
.tts-provider-badge.is-selected.is-type-local-kokoro,
.tts-provider-badge.is-selected.is-type-local-qwen3 {
  background: var(--md-on-primary);
  color: var(--md-primary);
}

.tts-badge-svg {
  width: 66%;
  height: 66%;
}

.tts-badge-svg.tts-badge-wide {
  width: 72%;
  height: 72%;
}

.tts-badge-svg.tts-badge-compact {
  width: 56%;
  height: 56%;
}

.tts-provider-badge.is-sm .tts-badge-svg {
  width: 70%;
  height: 70%;
}

.tts-provider-badge.is-sm .tts-badge-svg.tts-badge-wide {
  width: 76%;
  height: 76%;
}

.tts-provider-badge.is-sm .tts-badge-svg.tts-badge-compact {
  width: 60%;
  height: 60%;
}

.tts-badge-glyph {
  font-size: 18px;
  font-weight: 700;
  line-height: 1;
}

.tts-provider-badge.is-sm .tts-badge-glyph {
  font-size: 11.5px;
}
</style>
