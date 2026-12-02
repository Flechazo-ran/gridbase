module.exports = {
  moduleFileExtensions: ["js", "json", "ts"],
  rootDir: ".",
  testMatch: ["<rootDir>/test/integration/*.integration.spec.ts"],
  transform: {
    "^.+\\.ts$": [
      "ts-jest",
      { tsconfig: "<rootDir>/tsconfig.json" },
    ],
  },
  setupFiles: ["<rootDir>/test/integration/database-safety.setup.cjs"],
  testEnvironment: "node",
};
