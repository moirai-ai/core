/**
 * Resumes one consumer parked on a stream: the `resolve` of the promise it is waiting on, kept
 * until there is something for it to read.
 */
export type Wakeup = () => void;
