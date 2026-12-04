// Persists Concurrency Lab results in the MAIN database (experiment_batches,
// experiment_runs, experiment_events). Only results are stored here — the
// experiment inventories themselves live in throw-away sandbox databases.
// Reports and exports are always generated from these stored rows.
import { notFound } from '../domain/errors.js';
import { paging } from '../domain/validation.js';
import { summarize } from './runner.js';

const J = (v) => JSON.stringify(v ?? null);
const P = (v) => (v == null ? null : JSON.parse(v));

export class ExperimentStore {
  constructor(db) {
    this.db = db;
  }

  /** Saves a runner report as one batch. Returns the batch id. */
  save(report, { kind, startedBy = null, initialStock = null }) {
    const db = this.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      const batchId = Number(
        db
          .prepare(
            `INSERT INTO experiment_batches (kind, pause_ms, initial_stock, started_at, finished_at, duration_ms, total_runs, correct_runs, started_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            kind,
            report.pauseMs,
            J(initialStock ?? Object.fromEntries(report.seed.products.map((p) => [p.sku, p.physicalStock]))),
            report.startedAt,
            report.generatedAt,
            report.durationMs,
            report.runs.length,
            report.runs.filter((r) => r.correct).length,
            startedBy,
          ).lastInsertRowid,
      );
      const insRun = db.prepare(
        `INSERT INTO experiment_runs (batch_id, scenario_id, scenario_name, mode, schedule, pause_ms, started_at, finished_at, duration_ms,
           x_request, y_request, initial_inventory, final_inventory, expected, actual, step_results, successful_reservations,
           rejected_reservations, oversold_units, duplicate_modifications, matches_reference_model, consistency_ok, correct, violations)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      const insEvent = db.prepare(
        `INSERT INTO experiment_events (run_id, seq, actor, step, event_type, at, offset_ms, detail) VALUES (?,?,?,?,?,?,?,?)`,
      );
      const runIds = [];
      for (const r of report.runs) {
        const runId = Number(
          insRun.run(
            batchId,
            r.scenarioId,
            r.scenario,
            r.mode,
            r.schedule,
            r.pauseMs,
            r.startedAt,
            r.finishedAt,
            r.durationMs,
            J({ steps: r.xRequest }),
            J({ steps: r.yRequest, setup: r.setup }),
            J(r.initialInventory),
            J(r.finalInventory),
            J({ text: r.expected, outcomes: r.expectedOutcomes }),
            J({ text: r.actual, outcomes: r.actualOutcomes }),
            J(r.steps),
            r.successfulReservations,
            r.rejectedReservations,
            r.oversoldUnits,
            r.duplicateModifications,
            r.matchesReferenceModel ? 1 : 0,
            r.consistencyOk ? 1 : 0,
            r.correct ? 1 : 0,
            J(r.violations),
          ).lastInsertRowid,
        );
        runIds.push(runId);
        for (const e of r.timeline) insEvent.run(runId, e.seq, e.actor, e.step, e.type, e.at, e.offsetMs, J(e.detail));
      }
      db.exec('COMMIT');
      return { batchId, runIds };
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  listBatches({ page, pageSize } = {}) {
    const pg = paging({ page, pageSize }, { defaultSize: 20 });
    const total = this.db.prepare('SELECT COUNT(*) AS n FROM experiment_batches').get().n;
    const items = this.db
      .prepare('SELECT * FROM experiment_batches ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(pg.limit, pg.offset)
      .map((b) => this.batchDto(b));
    return { items, total, page: pg.page, pageSize: pg.pageSize };
  }

  batchDto(b) {
    const first = this.db.prepare('SELECT scenario_id, mode, schedule FROM experiment_runs WHERE batch_id = ? ORDER BY id LIMIT 1').get(b.id);
    return {
      id: b.id,
      kind: b.kind,
      pauseMs: b.pause_ms,
      initialStock: P(b.initial_stock),
      startedAt: b.started_at,
      finishedAt: b.finished_at,
      durationMs: b.duration_ms,
      totalRuns: b.total_runs,
      correctRuns: b.correct_runs,
      startedBy: b.started_by,
      firstRun: first ? { scenarioId: first.scenario_id, mode: first.mode, schedule: first.schedule } : null,
    };
  }

  getBatch(batchId) {
    const b = this.db.prepare('SELECT * FROM experiment_batches WHERE id = ?').get(batchId);
    if (!b) throw notFound(`Experiment batch ${batchId} not found`);
    const runs = this.runs({ batchId });
    return { batch: this.batchDto(b), summary: summarize(runs), runs };
  }

  latestComparative() {
    const b = this.db.prepare(`SELECT id FROM experiment_batches WHERE kind = 'COMPARATIVE' ORDER BY id DESC LIMIT 1`).get();
    return b ? this.getBatch(b.id) : null;
  }

  runs({ batchId, mode, scenarioId } = {}) {
    const where = [];
    const args = [];
    if (batchId) {
      where.push('batch_id = ?');
      args.push(Number(batchId));
    }
    if (mode) {
      where.push('mode = ?');
      args.push(mode);
    }
    if (scenarioId) {
      where.push('scenario_id = ?');
      args.push(scenarioId);
    }
    return this.db
      .prepare(`SELECT * FROM experiment_runs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id`)
      .all(...args)
      .map((r) => this.runDto(r));
  }

  runDto(r) {
    const expected = P(r.expected);
    const actual = P(r.actual);
    return {
      id: r.id,
      batchId: r.batch_id,
      scenarioId: r.scenario_id,
      scenario: r.scenario_name,
      mode: r.mode,
      schedule: r.schedule,
      pauseMs: r.pause_ms,
      startedAt: r.started_at,
      finishedAt: r.finished_at,
      durationMs: r.duration_ms,
      xRequest: P(r.x_request).steps,
      yRequest: P(r.y_request).steps,
      setup: P(r.y_request).setup ?? [],
      initialInventory: P(r.initial_inventory),
      finalInventory: P(r.final_inventory),
      inventory: P(r.final_inventory),
      expected: expected.text,
      expectedOutcomes: expected.outcomes,
      actual: actual.text,
      actualOutcomes: actual.outcomes,
      steps: P(r.step_results),
      successfulReservations: r.successful_reservations,
      rejectedReservations: r.rejected_reservations,
      oversoldUnits: r.oversold_units,
      duplicateModifications: r.duplicate_modifications,
      matchesReferenceModel: !!r.matches_reference_model,
      consistencyOk: !!r.consistency_ok,
      correct: !!r.correct,
      violations: P(r.violations),
    };
  }

  getRun(runId) {
    const r = this.db.prepare('SELECT * FROM experiment_runs WHERE id = ?').get(runId);
    if (!r) throw notFound(`Experiment run ${runId} not found`);
    const timeline = this.db
      .prepare('SELECT * FROM experiment_events WHERE run_id = ? ORDER BY seq')
      .all(runId)
      .map((e) => ({ seq: e.seq, actor: e.actor, step: e.step, type: e.event_type, at: e.at, offsetMs: e.offset_ms, detail: P(e.detail) }));
    return { ...this.runDto(r), timeline };
  }
}
