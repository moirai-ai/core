import { type JsonValue, type MoiraiEvent } from '../runs/model.js';
import { type ApprovalDecision, type PendingPause, type PendingQuestion } from './control.js';

/** What a node run produced when it succeeded: its output, its cost, and a router's choice. */
export type SucceededOutcome = {
  ok: true;
  output: JsonValue;
  usd: number;
  routerNext?: string[];
};

/** The result of running one node: its output (on success) or a reason (on failure). */
export type NodeOutcome = SucceededOutcome | { ok: false; message?: string };

/** A resolved wait in the scheduler's race, tagged so the loop can attribute and dispatch it. */
export type LoopSignal =
  | { kind: SignalKind.Node; nodeId: string; step: IteratorResult<MoiraiEvent, NodeOutcome> }
  | { kind: SignalKind.Approval; nodeId: string; decision: ApprovalDecision }
  | { kind: SignalKind.Question; pending: PendingQuestion | null }
  | { kind: SignalKind.Answer; nodeId: string; pending: PendingQuestion; value: JsonValue }
  | { kind: SignalKind.Pause; pending: PendingPause | null }
  | { kind: SignalKind.Resume; pause: PendingPause; reason: string };

/** Discriminates the waits merged into the scheduler's race. */
export enum SignalKind {
  Node = 'node',
  Approval = 'approval',
  Question = 'question',
  Answer = 'answer',
  Pause = 'pause',
  Resume = 'resume',
}
