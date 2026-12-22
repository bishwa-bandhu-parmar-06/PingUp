/** PingUp app mark (frontend/assets/brand/logo.svg), drawn inline so it scales crisply at any size. */
export function LogoMark({ className = 'size-9', title }: { className?: string; title?: string }) {
  return (
    <svg viewBox="0 0 1024 1024" className={className} role={title ? 'img' : undefined} aria-hidden={title ? undefined : true}>
      {title && <title>{title}</title>}
      <defs>
        <linearGradient id="pu-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#B12A55" />
          <stop offset="1" stopColor="#5C162B" />
        </linearGradient>
        <radialGradient id="pu-h" cx="0.3" cy="0.2" r="0.8">
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.16" />
          <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="1024" height="1024" rx="300" fill="url(#pu-g)" />
      <rect width="1024" height="1024" rx="300" fill="url(#pu-h)" />
      <g transform="translate(225 225) scale(23.9)">
        <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" fill="none" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        <path d="m8.5 13.6 3.5-3.5 3.5 3.5" fill="none" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="20.3" cy="3.7" r="1.65" fill="#FFD6E2" />
      </g>
    </svg>
  );
}

export function Wordmark({ className = '' }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <LogoMark className="size-8" />
      <span className="font-display text-xl font-extrabold tracking-tight text-ink">PingUp</span>
    </span>
  );
}
