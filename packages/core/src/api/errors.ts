import { oneLine } from "./text";

/** The Server URL setting cannot be used; the message is shown to the user. */
export class ServerUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServerUrlError";
  }
}

/** A known field of a server answer has the wrong type, or the answer is not JSON. */
export class MalformedAnswer extends Error {
  constructor(message: string) {
    super(oneLine(message));
    this.name = "MalformedAnswer";
  }
}

/** A known job event whose data cannot be read. */
export class MalformedEvent extends Error {
  constructor(event: string, seq: number, reason: string) {
    super(oneLine(`Malformed ${event} event #${seq}: ${reason}`));
    this.name = "MalformedEvent";
  }
}
