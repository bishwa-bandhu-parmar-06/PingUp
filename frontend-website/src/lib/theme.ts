// Kept out of the 'use client' ThemeToggle module: the server layout needs the string itself, not a client reference.
/** Runs before first paint: saved choice, else the system setting (unknown → dark, PingUp's home look). */
export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem('pingup-theme');if(t!=='light'&&t!=='dark'){t=window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'}document.documentElement.dataset.theme=t}catch(e){document.documentElement.dataset.theme='dark'}})();`;
