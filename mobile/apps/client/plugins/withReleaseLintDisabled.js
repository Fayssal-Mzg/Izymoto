// Le module Android de @stripe/stripe-react-native déclare en compileOnly une dépendance (push provisioning)
// qui tire play-services-tapandpay, non publié : l'analyse lint « vital » de la compilation release échoue à la
// résoudre. On retire cette analyse de la compilation release (elle ne change rien à l'APK produit).
const { withAppBuildGradle } = require("@expo/config-plugins");

const MARKER = "// izymoto: release lint vital disabled";

module.exports = function withReleaseLintDisabled(config) {
  return withAppBuildGradle(config, (cfg) => {
    const src = cfg.modResults.contents;
    if (!src.includes(MARKER)) {
      cfg.modResults.contents = src.replace(
        /android\s*\{/,
        (m) => `${m}\n    ${MARKER}\n    lint {\n        checkReleaseBuilds false\n        abortOnError false\n    }\n`,
      );
    }
    return cfg;
  });
};
