/* ============================================================================
   HOMURA · Storybook 共享媒体 Fixtures
   ========================================================================== */

export const MOCK_COVER_DATA_URL = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 840">' +
  '<defs>' +
  '<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">' +
  '<stop offset="0%" stop-color="#6750A4"/>' +
  '<stop offset="55%" stop-color="#8B6FCD"/>' +
  '<stop offset="100%" stop-color="#E8B4D8"/>' +
  '</linearGradient>' +
  '<linearGradient id="card" x1="0" y1="0" x2="0" y2="1">' +
  '<stop offset="0%" stop-color="rgba(255,255,255,0.28)"/>' +
  '<stop offset="100%" stop-color="rgba(255,255,255,0.08)"/>' +
  '</linearGradient>' +
  '</defs>' +
  '<rect width="600" height="840" fill="url(#bg)"/>' +
  '<circle cx="480" cy="140" r="170" fill="rgba(255,255,255,0.16)"/>' +
  '<circle cx="110" cy="700" r="210" fill="rgba(255,214,235,0.22)"/>' +
  '<rect x="52" y="56" width="496" height="728" rx="34" fill="url(#card)" stroke="rgba(255,255,255,0.35)" stroke-width="2"/>' +
  '<path d="M300 225 L322 288 L385 310 L322 332 L300 395 L278 332 L215 310 L278 288 Z" fill="#FFF8FF"/>' +
  '<text x="300" y="510" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="44" fill="#FFFFFF">HOMURA</text>' +
  '<text x="300" y="562" text-anchor="middle" font-family="sans-serif" font-size="22" fill="rgba(255,255,255,0.88)">DEMO COVER · VOL.01</text>' +
  '<rect x="210" y="618" width="180" height="6" rx="3" fill="rgba(255,255,255,0.65)"/>' +
  '</svg>'
);

export const MOCK_ILLUSTRATION_DATA_URL = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 1680">' +
  '<defs>' +
  '<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">' +
  '<stop offset="0%" stop-color="#1E1B3A"/>' +
  '<stop offset="48%" stop-color="#4A3F8F"/>' +
  '<stop offset="82%" stop-color="#A67DB8"/>' +
  '<stop offset="100%" stop-color="#F2B8C6"/>' +
  '</linearGradient>' +
  '<radialGradient id="moon" cx="50%" cy="50%" r="50%">' +
  '<stop offset="0%" stop-color="#FFFCE8"/>' +
  '<stop offset="70%" stop-color="#FFE8B6"/>' +
  '<stop offset="100%" stop-color="rgba(255,232,182,0)"/>' +
  '</radialGradient>' +
  '</defs>' +
  '<rect width="1200" height="1680" fill="url(#sky)"/>' +
  '<circle cx="880" cy="360" r="240" fill="url(#moon)"/>' +
  '<circle cx="880" cy="360" r="108" fill="#FFF9E2"/>' +
  '<path d="M0 1120 Q300 960 620 1100 T1200 1030 V1680 H0 Z" fill="#2A2450"/>' +
  '<path d="M0 1270 Q340 1140 700 1260 T1200 1190 V1680 H0 Z" fill="#1C1838"/>' +
  '<path d="M230 270 L246 312 L288 328 L246 344 L230 386 L214 344 L172 328 L214 312 Z" fill="#FFF5FF"/>' +
  '<path d="M540 180 L552 210 L582 222 L552 234 L540 264 L528 234 L498 222 L528 210 Z" fill="#E3D7FF"/>' +
  '<path d="M360 540 L370 564 L394 574 L370 584 L360 608 L350 584 L326 574 L350 564 Z" fill="#FFD9F0"/>' +
  '<g fill="none" stroke="rgba(255,255,255,0.45)" stroke-width="2">' +
  '<rect x="64" y="64" width="1072" height="1552" rx="28"/>' +
  '<line x1="600" y1="64" x2="600" y2="120"/>' +
  '<line x1="600" y1="1560" x2="600" y2="1616"/>' +
  '</g>' +
  '<text x="600" y="1480" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="48" fill="rgba(255,255,255,0.92)">HOMURA ILLUSTRATION</text>' +
  '<text x="600" y="1536" text-anchor="middle" font-family="sans-serif" font-size="26" fill="rgba(255,255,255,0.72)">1200 × 1680 · 缩放 / 平移 / 旋转测试图</text>' +
  '</svg>'
);
