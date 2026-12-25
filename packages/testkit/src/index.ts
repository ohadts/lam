export {
  type ConformanceOptions,
  type Started,
  describeConformance,
  isLicensed,
} from "./conformance.js";
export { rememberDigests } from "./digests.js";
export { describeDocker } from "./describe-docker.js";
export { DOCKER_SKIP_MESSAGE, resolveDockerAvailability } from "./docker.js";
export {
  InfoOutputSchema,
  ListOutputSchema,
  StatusOutputSchema,
  SnapshotsOutputSchema,
  fixtureDigests,
} from "./cli-output.js";
export { type FakeImage, fakeImage, saveFakeImage } from "./fake-images.js";
export { FakeRuntime } from "./fake-runtime.js";
