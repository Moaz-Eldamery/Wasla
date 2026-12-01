# Queue time estimator

The learned wait-time model, with a fallback to the simple estimate.

**Rule:** Only used if it beats the simple estimate by at least 10%.

## Files

- `features.py`: the queue facts the model sees (no patient data) and how they become its six inputs, including the simple estimate itself and the expected rest of the current visit.
- `history.py`: synthetic past visits (fixed seed, time order): each doctor sees a line one at a time, slower in the afternoon. The doctor's average is computed like the core's (30 days, at least 5 visits, else 15 minutes).
- `model.py`: the linear least-squares model in plain Python, the chronological split (latest ≥ 500 visits for testing) and the gate (≥ 10% lower average error, KAN-48).
- `store.py`: saves every run to `public.wait_time_models` (insert only) and loads the newest enabled one.
- `train.py`: `python -m app.queue_time_estimator.train`: trains, tests, saves and prints the result.
- `schemas.py`, `service.py`, `router.py`: internal `POST /internal/queue/wait-estimate` (core → AI only). Answers `NO_MODEL` when nothing passed; reloads the model every 5 minutes.
