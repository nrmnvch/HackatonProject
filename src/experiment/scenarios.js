// The four test sequences of the Concurrency Lab / comparative experiment.
// `setup` steps run with the production service before the schedule starts;
// `orderRef` names refer to orders created in setup. Expected outcomes are NOT
// written here: they are computed by the independent reference model.

export const SCHEDULES = [
  { id: 'X_BEFORE_Y', label: 'Manager X first' },
  { id: 'Y_BEFORE_X', label: 'Manager Y first' },
  { id: 'CONCURRENT', label: 'Simultaneous (common start signal)' },
];

export const MODES = [
  { id: 'A', label: 'Mode A — physical stock check only' },
  { id: 'B', label: 'Mode B — non-atomic availability check' },
  { id: 'C', label: 'Mode C — atomic transactional reservation' },
];

export const SCENARIOS = [
  {
    id: 'S1',
    name: 'Competing for the same SKU',
    description: 'Manager X requests 4×N1, Manager Y requests 3×N1. Only one of them can be reserved.',
    setup: [],
    actors: {
      X: [{ op: 'confirm', key: 'S1-X', lines: [{ sku: 'N1', quantity: 4 }] }],
      Y: [{ op: 'confirm', key: 'S1-Y', lines: [{ sku: 'N1', quantity: 3 }] }],
    },
  },
  {
    id: 'S2',
    name: 'Multi-product reservation',
    description:
      'Manager X requests 4×N1 + 1×P1, Manager Y requests 3×N1 + 1×F1. Exactly one complete order may be reserved; the other must be rejected entirely.',
    setup: [],
    actors: {
      X: [{ op: 'confirm', key: 'S2-X', lines: [{ sku: 'N1', quantity: 4 }, { sku: 'P1', quantity: 1 }] }],
      Y: [{ op: 'confirm', key: 'S2-Y', lines: [{ sku: 'N1', quantity: 3 }, { sku: 'F1', quantity: 1 }] }],
    },
  },
  {
    id: 'S3',
    name: 'Duplicate request / lost response',
    description:
      'Manager X reserves 4×N1 + 1×P1; the commit succeeds but the response is lost, so X retries with the same Idempotency-Key. Manager Y orders 1×N1 + 1×F1. The retry must return the original order and change nothing.',
    setup: [],
    actors: {
      X: [
        { op: 'confirm', key: 'S3-X', lines: [{ sku: 'N1', quantity: 4 }, { sku: 'P1', quantity: 1 }], lostResponse: true },
        { op: 'confirm', key: 'S3-X', lines: [{ sku: 'N1', quantity: 4 }, { sku: 'P1', quantity: 1 }], retryOf: 0 },
      ],
      Y: [{ op: 'confirm', key: 'S3-Y', lines: [{ sku: 'N1', quantity: 1 }, { sku: 'F1', quantity: 1 }] }],
    },
  },
  {
    id: 'S4',
    name: 'Partial fulfilment and cancellation',
    description:
      'Setup reserves order O1 = 4×N1 + 2×P1 for Manager X. X issues 1×N1 (response lost, retried with the same key), then cancels O1 twice. Only the remaining 3×N1 + 2×P1 may be released; the issued unit is never restored. Manager Y orders 3×N1 + 1×F1, which only fits after the cancellation.',
    setup: [{ op: 'confirm', ref: 'O1', manager: 'Manager X', key: 'S4-setup', lines: [{ sku: 'N1', quantity: 4 }, { sku: 'P1', quantity: 2 }] }],
    actors: {
      X: [
        { op: 'fulfill', key: 'S4-X-fulfil', orderRef: 'O1', lines: [{ sku: 'N1', quantity: 1 }], lostResponse: true },
        { op: 'fulfill', key: 'S4-X-fulfil', orderRef: 'O1', lines: [{ sku: 'N1', quantity: 1 }], retryOf: 0 },
        { op: 'cancel', key: 'S4-X-cancel-1', orderRef: 'O1' },
        { op: 'cancel', key: 'S4-X-cancel-2', orderRef: 'O1' },
      ],
      Y: [{ op: 'confirm', key: 'S4-Y', lines: [{ sku: 'N1', quantity: 3 }, { sku: 'F1', quantity: 1 }] }],
    },
  },
];

export const scenarioById = (id) => SCENARIOS.find((s) => s.id === id);
