/** Animated WebP in React Native's <Image> (GIPHY stickers): app/build.gradle then adds Fresco's animated-webp. */
const { withGradleProperties } = require('expo/config-plugins');

module.exports = function withAnimatedWebp(config) {
  return withGradleProperties(config, (c) => {
    const set = (key, value) => {
      const item = c.modResults.find((p) => p.type === 'property' && p.key === key);
      if (item) item.value = value;
      else c.modResults.push({ type: 'property', key, value });
    };
    set('expo.webp.enabled', 'true');
    set('expo.webp.animated', 'true');
    return c;
  });
};
