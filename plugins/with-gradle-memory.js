const { withGradleProperties } = require("@expo/config-plugins");

const GRADLE_PROPERTIES = {
  "org.gradle.jvmargs": "-Xmx2048m -XX:MaxMetaspaceSize=512m -Dfile.encoding=UTF-8",
  "org.gradle.workers.max": "2",
  "org.gradle.daemon": "false",
};

module.exports = function withGradleMemory(config) {
  return withGradleProperties(config, (modConfig) => {
    const keys = new Set(Object.keys(GRADLE_PROPERTIES));
    modConfig.modResults = modConfig.modResults.filter(
      (item) => item.type !== "property" || !keys.has(item.key),
    );
    for (const [key, value] of Object.entries(GRADLE_PROPERTIES)) {
      modConfig.modResults.push({ type: "property", key, value });
    }
    return modConfig;
  });
};
