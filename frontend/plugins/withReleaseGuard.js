/** Stops a store (EAS `production`) build that has no server or a non-HTTPS one. */
function releaseProblem(env) {
  if (env.EAS_BUILD_PROFILE !== 'production') return null;
  const url = (env.EXPO_PUBLIC_API_URL ?? '').trim();
  if (!url) return 'EXPO_PUBLIC_API_URL is not set: this production build would ship as the offline demo.';
  if (!/^https:\/\//i.test(url)) return 'EXPO_PUBLIC_API_URL must start with https:// in a production build.';
  return null;
}

module.exports = function withReleaseGuard(config) {
  const problem = releaseProblem(process.env);
  if (problem) throw new Error(`[PingUp release guard] ${problem}`);
  return config;
};
module.exports.releaseProblem = releaseProblem;
