// @stripe/stripe-react-native déclare en compileOnly le module « push provisioning » (cartes Issuing), qui tire
// play-services-tapandpay, non publié, et dont les classes sont absentes à l'exécution. Deux effets sur la
// compilation release, neutralisés ici sans changer le comportement de l'appli (fonction non utilisée) :
// 1. l'analyse lint « vital » ne peut pas résoudre la dépendance → retirée de la compilation release ;
// 2. R8 signale les classes manquantes → règle -dontwarn limitée à ce paquet.
// 3. firebase-auth (tiré par @react-native-firebase/auth) est compilé avec Kotlin 2.4, plus récent que celui
//    d'Expo SDK 58 (2.2) : contrôle de version des métadonnées Kotlin désactivé pour les modules Android.
const fs = require("fs");
const path = require("path");
const { withAppBuildGradle, withDangerousMod, withProjectBuildGradle } = require("@expo/config-plugins");

const MARKER = "// izymoto: release lint vital disabled";
const PROGUARD_RULE = "-dontwarn com.stripe.android.pushProvisioning.**";
const KOTLIN_MARKER = "// izymoto: kotlin metadata version check skipped";
const KOTLIN_BLOCK = `
${KOTLIN_MARKER}
subprojects {
    ["org.jetbrains.kotlin.android", "kotlin-android"].each { pluginId ->
        plugins.withId(pluginId) {
            tasks.withType(org.jetbrains.kotlin.gradle.tasks.KotlinCompile).configureEach {
                if (!compilerOptions.freeCompilerArgs.get().contains("-Xskip-metadata-version-check")) {
                    compilerOptions.freeCompilerArgs.add("-Xskip-metadata-version-check")
                }
            }
        }
    }
}
`;

module.exports = function withReleaseLintDisabled(config) {
  config = withAppBuildGradle(config, (cfg) => {
    const src = cfg.modResults.contents;
    if (!src.includes(MARKER)) {
      cfg.modResults.contents = src.replace(
        /android\s*\{/,
        (m) => `${m}\n    ${MARKER}\n    lint {\n        checkReleaseBuilds false\n        abortOnError false\n    }\n`,
      );
    }
    return cfg;
  });
  config = withProjectBuildGradle(config, (cfg) => {
    if (!cfg.modResults.contents.includes(KOTLIN_MARKER)) {
      cfg.modResults.contents = `${cfg.modResults.contents.trimEnd()}\n${KOTLIN_BLOCK}`;
    }
    return cfg;
  });
  return withDangerousMod(config, [
    "android",
    async (cfg) => {
      const file = path.join(cfg.modRequest.platformProjectRoot, "app", "proguard-rules.pro");
      const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
      if (!current.includes(PROGUARD_RULE)) {
        fs.writeFileSync(file, `${current.trimEnd()}\n\n# izymoto: Stripe push provisioning non embarqué\n${PROGUARD_RULE}\n`);
      }
      return cfg;
    },
  ]);
};
