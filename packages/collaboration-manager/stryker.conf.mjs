// @ts-check
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const config = {
  _comment:
    "This config was generated using 'stryker init'. Please take a look at: https://stryker-mutator.io/docs/stryker-js/configuration/ for more information.",
  packageManager: "yarn",
  thresholds: {
    break: 0,
  },
  thresholds_comment: "Minimum required coverage. Increase once we're closer to 100%.",
  clearTextReporter: {
    allowEmojis: true,
  },
  reporters: [
    "json",
    "html",
    "clear-text",
    "progress",
    "dashboard",
  ],
  testRunner: "jest",
  testRunner_comment:
    "Take a look at https://stryker-mutator.io/docs/stryker-js/jest-runner for information about the jest plugin.",
  /*
   * Jest ignores test/mocks, so it can't tell that specs which create the manager with a mock are related to the source
   */
  jest: {
    enableFindRelatedTests: false,
  },
  coverageAnalysis: "perTest",
  tsconfigFile: "tsconfig.json",
  checkers: ["typescript"],
  timeoutMS: 10000,
  mutate: ["./src/**/*.ts", "!./src/**/mocks/*.ts", "!./src/**/__mocks__/*.ts", "!./src/**/*.spec.ts"],
  /*
   * In some cases PRs might not have any unit-tests
   */
  allowEmpty: true,
};

export default config;
