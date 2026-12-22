import { ImageResponse } from 'next/og';

export const alt = 'PingUp: private, end-to-end encrypted messaging for Android';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

/** Social preview card (Open Graph + Twitter), rendered at build time. */
export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          padding: '80px 96px',
          background: 'radial-gradient(70% 90% at 20% 0%, rgba(139,30,63,0.55) 0%, #0F0F12 70%)',
          backgroundColor: '#0F0F12',
          color: '#F2F2F5',
          fontFamily: 'sans-serif',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 28 }}>
          <svg width="120" height="120" viewBox="0 0 1024 1024">
            <defs>
              <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#B12A55" />
                <stop offset="1" stopColor="#5C162B" />
              </linearGradient>
            </defs>
            <rect width="1024" height="1024" rx="300" fill="url(#g)" />
            <g transform="translate(225 225) scale(23.9)">
              <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" fill="none" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
              <path d="m8.5 13.6 3.5-3.5 3.5 3.5" fill="none" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
              <circle cx="20.3" cy="3.7" r="1.65" fill="#FFD6E2" />
            </g>
          </svg>
          <div style={{ fontSize: 88, fontWeight: 800, letterSpacing: -2 }}>PingUp</div>
        </div>
        <div style={{ marginTop: 44, fontSize: 60, fontWeight: 700, lineHeight: 1.1, letterSpacing: -1, maxWidth: 960 }}>
          Private messaging that stays yours.
        </div>
        <div style={{ marginTop: 28, fontSize: 30, color: '#9A9AA5' }}>
          End-to-end encrypted chats, voice & video calls · Android
        </div>
      </div>
    ),
    size,
  );
}
