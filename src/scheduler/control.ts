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
  questions(): AsyncIterable<PendingQuestion>;
}

/**
 * The port through which the executor obtains human decisions and answers. It requests each and
 * awaits a promise, so the run keeps scheduling other nodes while one node waits. The public `Run`
 * object implements this port; tests supply a fake.
 */
export interface RunControl {
  requestApproval(request: ApprovalRequest): Promise<ApprovalDecision>;
  requestAnswer(question: ClarifyQuestion): Promise<JsonValue>;
}
