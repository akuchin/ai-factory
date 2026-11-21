export const RUNNER_TOUCH_MS = 10000;

/** Must stay larger than the touch interval, or a live runner shows as offline between two touches. */
export const RUNNER_OFFLINE_SECONDS = (RUNNER_TOUCH_MS * 3) / 1000;
