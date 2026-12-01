from fastapi import FastAPI

from app.admin_chatbot.knowledge_base_router import router as knowledge_base_router
from app.admin_chatbot.router import router as admin_chatbot_router
from app.patient_assistant.router import router as symptom_checker_router
from app.queue_time_estimator.router import router as wait_estimate_router
from app.result_explanation.router import router as result_explanation_router

app = FastAPI(title="Wasla AI service")
app.include_router(admin_chatbot_router)
app.include_router(knowledge_base_router)
app.include_router(symptom_checker_router)
app.include_router(result_explanation_router)
app.include_router(wait_estimate_router)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
