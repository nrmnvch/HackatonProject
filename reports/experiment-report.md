# Comparative experiment — inventory reservation modes

Generated: 2026-12-04T07:36:29.446Z · duration 18.5 s · pause between read and write: 150 ms

Initial inventory (seed): N1 Notebook ×5, P1 Pen set ×3, F1 Folder ×2

## Summary

| Mode | Correct runs | Failed | Correctness | Overselling incidents | Oversold units | Duplicate incidents | Duplicate stock modifications |
|---|---|---|---|---|---|---|---|
| Mode A — physical stock check only | **0 / 12** | 12 | 0% | 9 | 24 | 6 | 6 |
| Mode B — non-atomic availability check | **4 / 12** | 8 | 33.3% | 2 | 4 | 3 | 3 |
| Mode C — atomic transactional reservation | **12 / 12** | 0 | 100% | 0 | 0 | 0 | 0 |

## Scenarios

- **S1 — Competing for the same SKU.** Manager X requests 4×N1, Manager Y requests 3×N1. Only one of them can be reserved.
- **S2 — Multi-product reservation.** Manager X requests 4×N1 + 1×P1, Manager Y requests 3×N1 + 1×F1. Exactly one complete order may be reserved; the other must be rejected entirely.
- **S3 — Duplicate request / lost response.** Manager X reserves 4×N1 + 1×P1; the commit succeeds but the response is lost, so X retries with the same Idempotency-Key. Manager Y orders 1×N1 + 1×F1. The retry must return the original order and change nothing.
- **S4 — Partial fulfilment and cancellation.** Setup reserves order O1 = 4×N1 + 2×P1 for Manager X. X issues 1×N1 (response lost, retried with the same key), then cancels O1 twice. Only the remaining 3×N1 + 2×P1 may be released; the issued unit is never restored. Manager Y orders 3×N1 + 1×F1, which only fits after the cancellation.

## All runs

| Scenario | Mode | Schedule | Expected result (any of) | Actual result | Inventory (phys/res/avail) | Oversold | Duplicates | Correct |
|---|---|---|---|---|---|---|---|---|
| S1 Competing for the same SKU | A | Manager X first | X1 RESERVED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 3 | X1 RESERVED, Y1 RESERVED ⇒ F1 avail 2 · N1 avail -2 · P1 avail 3 | F1 2/0/2<br>N1 5/7/-2<br>P1 3/0/3 | 2 | 0 | ❌ |
| S1 Competing for the same SKU | A | Manager Y first | Y1 RESERVED, X1 REJECTED ⇒ F1 avail 2 · N1 avail 2 · P1 avail 3 | X1 RESERVED, Y1 RESERVED ⇒ F1 avail 2 · N1 avail -2 · P1 avail 3 | F1 2/0/2<br>N1 5/7/-2<br>P1 3/0/3 | 2 | 0 | ❌ |
| S1 Competing for the same SKU | A | Simultaneous | X1 RESERVED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 3<br>**or** Y1 RESERVED, X1 REJECTED ⇒ F1 avail 2 · N1 avail 2 · P1 avail 3 | X1 RESERVED, Y1 RESERVED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 3 | F1 2/0/2<br>N1 5/4/1<br>P1 3/0/3 | 2 | 0 | ❌ |
| S2 Multi-product reservation | A | Manager X first | X1 RESERVED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 2 | X1 RESERVED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail -2 · P1 avail 2 | F1 2/1/1<br>N1 5/7/-2<br>P1 3/1/2 | 2 | 0 | ❌ |
| S2 Multi-product reservation | A | Manager Y first | Y1 RESERVED, X1 REJECTED ⇒ F1 avail 1 · N1 avail 2 · P1 avail 3 | X1 RESERVED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail -2 · P1 avail 2 | F1 2/1/1<br>N1 5/7/-2<br>P1 3/1/2 | 2 | 0 | ❌ |
| S2 Multi-product reservation | A | Simultaneous | X1 RESERVED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 2<br>**or** Y1 RESERVED, X1 REJECTED ⇒ F1 avail 1 · N1 avail 2 · P1 avail 3 | X1 RESERVED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail 2 · P1 avail 2 | F1 2/1/1<br>N1 5/3/2<br>P1 3/1/2 | 2 | 0 | ❌ |
| S3 Duplicate request / lost response | A | Manager X first | X1 RESERVED, X2 RESERVED (same order), Y1 RESERVED ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2 | X1 RESERVED, X2 RESERVED (NEW order), Y1 RESERVED ⇒ F1 avail 1 · N1 avail -4 · P1 avail 1 | F1 2/1/1<br>N1 5/9/-4<br>P1 3/2/1 | 4 | 1 | ❌ |
| S3 Duplicate request / lost response | A | Manager Y first | Y1 RESERVED, X1 RESERVED, X2 RESERVED (same order) ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2 | X1 RESERVED, X2 RESERVED (NEW order), Y1 RESERVED ⇒ F1 avail 1 · N1 avail -4 · P1 avail 1 | F1 2/1/1<br>N1 5/9/-4<br>P1 3/2/1 | 4 | 1 | ❌ |
| S3 Duplicate request / lost response | A | Simultaneous | X1 RESERVED, X2 RESERVED (same order), Y1 RESERVED ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2<br>**or** X1 RESERVED, Y1 RESERVED, X2 RESERVED (same order) ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2<br>**or** Y1 RESERVED, X1 RESERVED, X2 RESERVED (same order) ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2 | X1 RESERVED, X2 RESERVED (NEW order), Y1 RESERVED ⇒ F1 avail 1 · N1 avail -3 · P1 avail 1 | F1 2/1/1<br>N1 5/8/-3<br>P1 3/2/1 | 4 | 1 | ❌ |
| S4 Partial fulfilment and cancellation | A | Manager X first | X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail 1 · P1 avail 3 | X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail 0 · P1 avail 3 | F1 2/1/1<br>N1 3/3/0<br>P1 3/0/3 | 0 | 1 | ❌ |
| S4 Partial fulfilment and cancellation | A | Manager Y first | Y1 REJECTED, X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED ⇒ F1 avail 2 · N1 avail 4 · P1 avail 3 | X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail 0 · P1 avail 3 | F1 2/1/1<br>N1 3/3/0<br>P1 3/0/3 | 0 | 1 | ❌ |
| S4 Partial fulfilment and cancellation | A | Simultaneous | X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail 1 · P1 avail 3<br>**or** X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, Y1 RESERVED, X4 ALREADY_CANCELLED ⇒ F1 avail 1 · N1 avail 1 · P1 avail 3<br>**or** X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), Y1 REJECTED, X3 CANCELLED, X4 ALREADY_CANCELLED ⇒ F1 avail 2 · N1 avail 4 · P1 avail 3<br>**or** X1 PARTIALLY_FULFILLED, Y1 REJECTED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED ⇒ F1 avail 2 · N1 avail 4 · P1 avail 3<br>**or** Y1 REJECTED, X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED ⇒ F1 avail 2 · N1 avail 4 · P1 avail 3 | X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail 3 · P1 avail 3 | F1 2/1/1<br>N1 3/0/3<br>P1 3/0/3 | 0 | 1 | ❌ |
| S1 Competing for the same SKU | B | Manager X first | X1 RESERVED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 3 | X1 RESERVED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 3 | F1 2/0/2<br>N1 5/4/1<br>P1 3/0/3 | 0 | 0 | ✅ |
| S1 Competing for the same SKU | B | Manager Y first | Y1 RESERVED, X1 REJECTED ⇒ F1 avail 2 · N1 avail 2 · P1 avail 3 | X1 REJECTED, Y1 RESERVED ⇒ F1 avail 2 · N1 avail 2 · P1 avail 3 | F1 2/0/2<br>N1 5/3/2<br>P1 3/0/3 | 0 | 0 | ✅ |
| S1 Competing for the same SKU | B | Simultaneous | X1 RESERVED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 3<br>**or** Y1 RESERVED, X1 REJECTED ⇒ F1 avail 2 · N1 avail 2 · P1 avail 3 | X1 RESERVED, Y1 RESERVED ⇒ F1 avail 2 · N1 avail 2 · P1 avail 3 | F1 2/0/2<br>N1 5/3/2<br>P1 3/0/3 | 2 | 0 | ❌ |
| S2 Multi-product reservation | B | Manager X first | X1 RESERVED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 2 | X1 RESERVED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 2 | F1 2/0/2<br>N1 5/4/1<br>P1 3/1/2 | 0 | 0 | ✅ |
| S2 Multi-product reservation | B | Manager Y first | Y1 RESERVED, X1 REJECTED ⇒ F1 avail 1 · N1 avail 2 · P1 avail 3 | X1 REJECTED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail 2 · P1 avail 3 | F1 2/1/1<br>N1 5/3/2<br>P1 3/0/3 | 0 | 0 | ✅ |
| S2 Multi-product reservation | B | Simultaneous | X1 RESERVED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 2<br>**or** Y1 RESERVED, X1 REJECTED ⇒ F1 avail 1 · N1 avail 2 · P1 avail 3 | X1 RESERVED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail 2 · P1 avail 2 | F1 2/1/1<br>N1 5/3/2<br>P1 3/1/2 | 2 | 0 | ❌ |
| S3 Duplicate request / lost response | B | Manager X first | X1 RESERVED, X2 RESERVED (same order), Y1 RESERVED ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2 | X1 RESERVED, X2 REJECTED (NEW order), Y1 RESERVED ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2 | F1 2/1/1<br>N1 5/5/0<br>P1 3/1/2 | 0 | 0 | ❌ |
| S3 Duplicate request / lost response | B | Manager Y first | Y1 RESERVED, X1 RESERVED, X2 RESERVED (same order) ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2 | X1 RESERVED, X2 REJECTED (NEW order), Y1 RESERVED ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2 | F1 2/1/1<br>N1 5/5/0<br>P1 3/1/2 | 0 | 0 | ❌ |
| S3 Duplicate request / lost response | B | Simultaneous | X1 RESERVED, X2 RESERVED (same order), Y1 RESERVED ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2<br>**or** X1 RESERVED, Y1 RESERVED, X2 RESERVED (same order) ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2<br>**or** Y1 RESERVED, X1 RESERVED, X2 RESERVED (same order) ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2 | X1 RESERVED, X2 REJECTED (NEW order), Y1 RESERVED ⇒ F1 avail 1 · N1 avail 4 · P1 avail 2 | F1 2/1/1<br>N1 5/1/4<br>P1 3/1/2 | 0 | 0 | ❌ |
| S4 Partial fulfilment and cancellation | B | Manager X first | X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail 1 · P1 avail 3 | X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail 0 · P1 avail 3 | F1 2/1/1<br>N1 3/3/0<br>P1 3/0/3 | 0 | 1 | ❌ |
| S4 Partial fulfilment and cancellation | B | Manager Y first | Y1 REJECTED, X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED ⇒ F1 avail 2 · N1 avail 4 · P1 avail 3 | X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 3 · P1 avail 3 | F1 2/0/2<br>N1 3/0/3<br>P1 3/0/3 | 0 | 1 | ❌ |
| S4 Partial fulfilment and cancellation | B | Simultaneous | X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail 1 · P1 avail 3<br>**or** X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, Y1 RESERVED, X4 ALREADY_CANCELLED ⇒ F1 avail 1 · N1 avail 1 · P1 avail 3<br>**or** X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), Y1 REJECTED, X3 CANCELLED, X4 ALREADY_CANCELLED ⇒ F1 avail 2 · N1 avail 4 · P1 avail 3<br>**or** X1 PARTIALLY_FULFILLED, Y1 REJECTED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED ⇒ F1 avail 2 · N1 avail 4 · P1 avail 3<br>**or** Y1 REJECTED, X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED ⇒ F1 avail 2 · N1 avail 4 · P1 avail 3 | X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 3 · P1 avail 3 | F1 2/0/2<br>N1 3/0/3<br>P1 3/0/3 | 0 | 1 | ❌ |
| S1 Competing for the same SKU | C | Manager X first | X1 RESERVED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 3 | X1 RESERVED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 3 | F1 2/0/2<br>N1 5/4/1<br>P1 3/0/3 | 0 | 0 | ✅ |
| S1 Competing for the same SKU | C | Manager Y first | Y1 RESERVED, X1 REJECTED ⇒ F1 avail 2 · N1 avail 2 · P1 avail 3 | X1 REJECTED, Y1 RESERVED ⇒ F1 avail 2 · N1 avail 2 · P1 avail 3 | F1 2/0/2<br>N1 5/3/2<br>P1 3/0/3 | 0 | 0 | ✅ |
| S1 Competing for the same SKU | C | Simultaneous | X1 RESERVED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 3<br>**or** Y1 RESERVED, X1 REJECTED ⇒ F1 avail 2 · N1 avail 2 · P1 avail 3 | X1 REJECTED, Y1 RESERVED ⇒ F1 avail 2 · N1 avail 2 · P1 avail 3 | F1 2/0/2<br>N1 5/3/2<br>P1 3/0/3 | 0 | 0 | ✅ |
| S2 Multi-product reservation | C | Manager X first | X1 RESERVED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 2 | X1 RESERVED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 2 | F1 2/0/2<br>N1 5/4/1<br>P1 3/1/2 | 0 | 0 | ✅ |
| S2 Multi-product reservation | C | Manager Y first | Y1 RESERVED, X1 REJECTED ⇒ F1 avail 1 · N1 avail 2 · P1 avail 3 | X1 REJECTED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail 2 · P1 avail 3 | F1 2/1/1<br>N1 5/3/2<br>P1 3/0/3 | 0 | 0 | ✅ |
| S2 Multi-product reservation | C | Simultaneous | X1 RESERVED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 2<br>**or** Y1 RESERVED, X1 REJECTED ⇒ F1 avail 1 · N1 avail 2 · P1 avail 3 | X1 RESERVED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 1 · P1 avail 2 | F1 2/0/2<br>N1 5/4/1<br>P1 3/1/2 | 0 | 0 | ✅ |
| S3 Duplicate request / lost response | C | Manager X first | X1 RESERVED, X2 RESERVED (same order), Y1 RESERVED ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2 | X1 RESERVED, X2 RESERVED (same order), Y1 RESERVED ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2 | F1 2/1/1<br>N1 5/5/0<br>P1 3/1/2 | 0 | 0 | ✅ |
| S3 Duplicate request / lost response | C | Manager Y first | Y1 RESERVED, X1 RESERVED, X2 RESERVED (same order) ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2 | X1 RESERVED, X2 RESERVED (same order), Y1 RESERVED ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2 | F1 2/1/1<br>N1 5/5/0<br>P1 3/1/2 | 0 | 0 | ✅ |
| S3 Duplicate request / lost response | C | Simultaneous | X1 RESERVED, X2 RESERVED (same order), Y1 RESERVED ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2<br>**or** X1 RESERVED, Y1 RESERVED, X2 RESERVED (same order) ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2<br>**or** Y1 RESERVED, X1 RESERVED, X2 RESERVED (same order) ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2 | X1 RESERVED, X2 RESERVED (same order), Y1 RESERVED ⇒ F1 avail 1 · N1 avail 0 · P1 avail 2 | F1 2/1/1<br>N1 5/5/0<br>P1 3/1/2 | 0 | 0 | ✅ |
| S4 Partial fulfilment and cancellation | C | Manager X first | X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail 1 · P1 avail 3 | X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail 1 · P1 avail 3 | F1 2/1/1<br>N1 4/3/1<br>P1 3/0/3 | 0 | 0 | ✅ |
| S4 Partial fulfilment and cancellation | C | Manager Y first | Y1 REJECTED, X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED ⇒ F1 avail 2 · N1 avail 4 · P1 avail 3 | X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED, Y1 REJECTED ⇒ F1 avail 2 · N1 avail 4 · P1 avail 3 | F1 2/0/2<br>N1 4/0/4<br>P1 3/0/3 | 0 | 0 | ✅ |
| S4 Partial fulfilment and cancellation | C | Simultaneous | X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail 1 · P1 avail 3<br>**or** X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, Y1 RESERVED, X4 ALREADY_CANCELLED ⇒ F1 avail 1 · N1 avail 1 · P1 avail 3<br>**or** X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), Y1 REJECTED, X3 CANCELLED, X4 ALREADY_CANCELLED ⇒ F1 avail 2 · N1 avail 4 · P1 avail 3<br>**or** X1 PARTIALLY_FULFILLED, Y1 REJECTED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED ⇒ F1 avail 2 · N1 avail 4 · P1 avail 3<br>**or** Y1 REJECTED, X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED ⇒ F1 avail 2 · N1 avail 4 · P1 avail 3 | X1 PARTIALLY_FULFILLED, X2 PARTIALLY_FULFILLED (same order), X3 CANCELLED, X4 ALREADY_CANCELLED, Y1 RESERVED ⇒ F1 avail 1 · N1 avail 1 · P1 avail 3 | F1 2/1/1<br>N1 4/3/1<br>P1 3/0/3 | 0 | 0 | ✅ |

## Violations found by the reference checker

**S1 · Mode A · Manager X first**

- [NEGATIVE_AVAILABLE] N1: available quantity is negative (-2)
- [OVERSOLD] N1: 7 units promised but only 5 in stock — oversold by 2

**S1 · Mode A · Manager Y first**

- [NEGATIVE_AVAILABLE] N1: available quantity is negative (-2)
- [OVERSOLD] N1: 7 units promised but only 5 in stock — oversold by 2

**S1 · Mode A · Simultaneous**

- [RESERVED_COUNTER] N1: stored reserved 4 ≠ reservations held by active orders 7 (lost update)
- [OVERSOLD] N1: 7 units promised but only 5 in stock — oversold by 2
- [AUDIT_RESERVED] N1: audit log reserved sum 7 ≠ reserved 4

**S2 · Mode A · Manager X first**

- [NEGATIVE_AVAILABLE] N1: available quantity is negative (-2)
- [OVERSOLD] N1: 7 units promised but only 5 in stock — oversold by 2

**S2 · Mode A · Manager Y first**

- [NEGATIVE_AVAILABLE] N1: available quantity is negative (-2)
- [OVERSOLD] N1: 7 units promised but only 5 in stock — oversold by 2

**S2 · Mode A · Simultaneous**

- [RESERVED_COUNTER] N1: stored reserved 3 ≠ reservations held by active orders 7 (lost update)
- [OVERSOLD] N1: 7 units promised but only 5 in stock — oversold by 2
- [AUDIT_RESERVED] N1: audit log reserved sum 7 ≠ reserved 3

**S3 · Mode A · Manager X first**

- [NEGATIVE_AVAILABLE] N1: available quantity is negative (-4)
- [OVERSOLD] N1: 9 units promised but only 5 in stock — oversold by 4
- [DUPLICATE] 1 client request(s) changed inventory more than once: S3-X

**S3 · Mode A · Manager Y first**

- [NEGATIVE_AVAILABLE] N1: available quantity is negative (-4)
- [OVERSOLD] N1: 9 units promised but only 5 in stock — oversold by 4
- [DUPLICATE] 1 client request(s) changed inventory more than once: S3-X

**S3 · Mode A · Simultaneous**

- [NEGATIVE_AVAILABLE] N1: available quantity is negative (-3)
- [RESERVED_COUNTER] N1: stored reserved 8 ≠ reservations held by active orders 9 (lost update)
- [OVERSOLD] N1: 9 units promised but only 5 in stock — oversold by 4
- [AUDIT_RESERVED] N1: audit log reserved sum 9 ≠ reserved 8
- [DUPLICATE] 1 client request(s) changed inventory more than once: S3-X

**S4 · Mode A · Manager X first**

- [DUPLICATE] 1 client request(s) changed inventory more than once: S4-X-fulfil

**S4 · Mode A · Manager Y first**

- [DUPLICATE] 1 client request(s) changed inventory more than once: S4-X-fulfil

**S4 · Mode A · Simultaneous**

- [RESERVED_COUNTER] N1: stored reserved 0 ≠ reservations held by active orders 3 (lost update)
- [AUDIT_RESERVED] N1: audit log reserved sum 3 ≠ reserved 0
- [DUPLICATE] 1 client request(s) changed inventory more than once: S4-X-fulfil

**S1 · Mode B · Simultaneous**

- [RESERVED_COUNTER] N1: stored reserved 3 ≠ reservations held by active orders 7 (lost update)
- [OVERSOLD] N1: 7 units promised but only 5 in stock — oversold by 2
- [AUDIT_RESERVED] N1: audit log reserved sum 7 ≠ reserved 3

**S2 · Mode B · Simultaneous**

- [RESERVED_COUNTER] N1: stored reserved 3 ≠ reservations held by active orders 7 (lost update)
- [OVERSOLD] N1: 7 units promised but only 5 in stock — oversold by 2
- [AUDIT_RESERVED] N1: audit log reserved sum 7 ≠ reserved 3

**S3 · Mode B · Simultaneous**

- [RESERVED_COUNTER] N1: stored reserved 1 ≠ reservations held by active orders 5 (lost update)
- [AUDIT_RESERVED] N1: audit log reserved sum 5 ≠ reserved 1

**S4 · Mode B · Manager X first**

- [DUPLICATE] 1 client request(s) changed inventory more than once: S4-X-fulfil

**S4 · Mode B · Manager Y first**

- [DUPLICATE] 1 client request(s) changed inventory more than once: S4-X-fulfil

**S4 · Mode B · Simultaneous**

- [DUPLICATE] 1 client request(s) changed inventory more than once: S4-X-fulfil
