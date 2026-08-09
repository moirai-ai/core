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

/**
 * The port through which the executor obtains human decisions. It requests a decision and awaits
 * a promise, so the run keeps scheduling other nodes while one node waits. The public `Run` object
 * (a later milestone) implements this port; tests supply a fake.
 */
export interface RunControl {
  requestApproval(request: ApprovalRequest): Promise<ApprovalDecision>;
}
