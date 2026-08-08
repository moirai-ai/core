/** Base class for all errors thrown by the Moirai engine. */
export class MoiraiError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}
