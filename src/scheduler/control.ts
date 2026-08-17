import { type JsonValue } from '../runs/model.js';

/** A node's post-run approval request, handed to the run's control channel. */
export interface ApprovalRequest {
  nodeId: string;
  message: string;
  output: JsonValue;
}

/** The decision returned for an approval request. */
export interface ApprovalDecision {
  approved: boolean;
  reason?: string;
}

/** A mid-run clarification the agent asked for while a node was running. */
export interface ClarifyQuestion {
  nodeId: string;
  prompt: string;
  options?: string[];
  allowFreeform: boolean;
}

/** A raised question awaiting an answer; `respond` returns it to the agent as the tool result. */
export interface PendingQuestion {
  question: ClarifyQuestion;
  respond(value: JsonValue): void;
}

/**
 * The source of mid-node `ask_user` questions. It abstracts the transport (a socket to the
 * `moirai-ask` MCP bridge in production; a fake in tests) behind a stream of pending questions,
 * so the executor's pause/answer logic stays independent of the IPC layer.
 */
export interface ClarifyBridge {
  watchQuestions(): AsyncIterable<PendingQuestion>;
}

/**
 * A pause raised on a run: the node it holds — the whole run when absent — why it was raised, and
 * a promise settling with the reason it was lifted. The promise is created together with the
 * pause, so a resume can never arrive unobserved.
 */
export interface PendingPause {
  nodeId?: string;
  reason: string;
  resumed: Promise<string>;
}

/**
 * The port through which the executor obtains human decisions, answers, and pauses. It requests
 * each and awaits a promise, so the run keeps scheduling other nodes while one node waits. The
 * public `Run` object implements this port; tests supply a fake.
 */
export interface RunControl {
  requestApproval(request: ApprovalRequest): Promise<ApprovalDecision>;
  requestAnswer(question: ClarifyQuestion): Promise<JsonValue>;

  /**
   * The pauses raised on the run, streamed in the order they were raised so that several held
   * nodes queue up rather than overwrite one another. A control channel that cannot pause omits
   * it, and the run then never suspends.
   */
  watchPauses?(): AsyncIterable<PendingPause>;
}
