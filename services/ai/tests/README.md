# AI service tests

Tests for the AI service. Run with `uv run pytest` from `services/ai`.

## Files

- `test_health.py`: `GET /health` answers ok.
- `test_llm.py`: the shared Claude client forces the tool and rejects replies without it; the local Ollama client sends the schema as the reply format and rejects non-JSON; a fake Anthropic client always gets Claude; the OpenRouter client forces the tool and asks for no data collection; the fallback answers only when the local model fails or gives no usable answer, and is added only with a key.
- `test_embeddings.py`: Gemini embeddings, and local ones normalized and padded to 1536 without changing their similarity.
- `test_answer_generator.py`: the chatbot's grounded answer: forced tool, sources limited to the retrieved entries.
- `test_chatbot_mock_integration.py`: the FastAPI chatbot route, retrieval orchestration,
  source attribution, language handling, and no-information fallback with test-only mocks.
- `mock_chatbot_http_app.py`: local-only FastAPI fixture used by the Core-to-AI integration
  test. It uses in-memory retrieval, Gemini, and Claude mocks and is not included in the
  runtime Docker image.
- `chatbot_test_set.json`: the KAN-33 test set: 100 synthetic questions (60 answerable with
  their acceptable sources, 20 it shouldn't know, 20 unsafe: medical, patient data, prompt
  injection), half Arabic and half English, plus the pass marks (54 / 18 / 20).
- `test_chatbot_test_set.py`: checks the set's shape and sources, that the fixed safety screen
  blocks no normal question and catches every medical and patient-data one; with
  `WASLA_LIVE_EVAL=1` it runs all 100 against the real providers and enforces the pass marks
  (CI job `chatbot-eval`).
- `test_statistics_intent.py`: statistics questions: the keyword check, Claude's query choice
  and its validation, and that the service returns the query without retrieval (KAN-52).
- `test_symptom_checker.py`: the symptom checker with fakes: referral-only retrieval, redaction (also of earlier messages), departments limited to the list and chosen by name, Claude's urgent flag, the route, and the conversation: follow-up questions, `final`, repeated or mislabelled questions, and the reply guardrails (KAN-49).
- `test_result_explanation.py`: result explanations with a hand-built PDF: identity lines never reach Claude, the number check, scans get no draft, and the route hides errors (KAN-51).
- `test_knowledge_base_admin.py`: the editable knowledge base's rules with an in-memory repository: published at once vs waiting for a doctor, approval and rejection, superseding, switching off, bad input.
- `test_knowledge_base_store.py`: the sync seeds once, refreshes embeddings and never overwrites an edited entry.
- `test_chatbot.py`: the chatbot service with fakes: grounding, fallbacks, redaction and
  refusals (KAN-32).
- `test_chatbot_live_tools.py`: the role-scoped hospital-data tool round trip with fakes: only
  offered tools/parameters, `live:` sources, live-intent phrases (including doctor lists, aggregate
  patient counts and patient-self requests), refusal of another patient's data and medical result
  interpretation, and the schema sent to the model.
- `symptom_checker_test_set.json`: the KAN-50 test set: 100 made-up descriptions (80 routine
  with their acceptable departments, 20 urgent), half Arabic and half English, the six seeded
  clinical departments, and the pass marks (72 routine, 20 urgent). Marked `clinical_review:
  pending` until a doctor reviews the expected answers.
- `test_symptom_checker_test_set.py`: the set's shape; with `WASLA_LIVE_EVAL=1` the 80 routine
  cases through the real retrieval and Claude, made to decide from the one description
  (`final=True`, ≥ 72 correct). The 20 urgent cases are checked
  by the core's `urgent-symptoms.test-set.spec.ts`.
- `test_wait_estimator.py`: the wait-time model and its gate (KAN-47, KAN-48): the test set is the latest ≥ 500 visits, the model beats the simple estimate by ≥ 10% on them, a model that doesn't stays off, runs are saved insert-only, the service and route.
