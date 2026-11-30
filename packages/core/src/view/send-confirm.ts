/** More host names than this need a question before they are sent. */
export const QUIET_HOSTS = 50;
export const SEND = "Send";
export const CANCEL = "Cancel";

export function needsConfirm(hosts: number): boolean {
  return hosts > QUIET_HOSTS;
}

export function sendQuestion(hosts: number): string {
  return `Send ${hosts} host names to the Hirdman Radar server for a leak check?`;
}

/** The Send / Cancel dialog: Cancel is the default, so a stray Enter sends nothing; Send stays first, on the key S. */
export function sendDialog(question: string): {
  readonly message: string;
  readonly buttons: readonly [typeof SEND, typeof CANCEL];
  readonly initial: typeof CANCEL;
  readonly mnemonic: "S";
} {
  return {
    message: question,
    buttons: [SEND, CANCEL],
    initial: CANCEL,
    mnemonic: "S",
  };
}

/** True when the hosts may be sent: few of them, or `ask` says the user agreed. */
export async function sendAllowed(
  hosts: number,
  ask: (question: string) => boolean | Promise<boolean>,
): Promise<boolean> {
  return !needsConfirm(hosts) || (await ask(sendQuestion(hosts)));
}
