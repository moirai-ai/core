/**
 * Does nothing. Passed where a callback is required but there is nothing to do — swallowing the
 * rejection of a cleanup that is allowed to fail, for instance. Written as a returning arrow
 * because an empty function body is a lint error.
 */
export const noop = (): void => undefined;
