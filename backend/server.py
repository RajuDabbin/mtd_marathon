from fastapi import FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from contextlib import asynccontextmanager
import asyncio
import copy
import json
import os
import secrets
import uvicorn
import random
from datetime import datetime, timezone
from sqlalchemy import create_engine, Column, String, Integer, JSON, DateTime, Date, Time, Boolean, inspect, text
from sqlalchemy.ext.declarative import declarative_base
from sqlalchemy.orm import sessionmaker

# Modern lifespan event handler (replaces deprecated on_event("startup"))
@asynccontextmanager
async def lifespan(app: FastAPI):
    load_quizzes_from_file()
    hydrate_active_sessions()
    for session_id, session in list(active_sessions.items()):
        if session["isStarted"] and not session["isCompleted"]:
            asyncio.create_task(start_quiz_timeline(session_id, resume=True))
    yield

app = FastAPI(lifespan=lifespan)

cors_origins = [
    origin.strip()
    for origin in os.getenv(
        "CORS_ORIGINS",
        "http://localhost:5173,http://localhost:3000",
    ).split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.get("/health")
def health():
    return {"status": "ok"}

@app.get("/ready")
def ready():
    db = SessionLocal()
    try:
        db.execute(text("SELECT 1"))
        return {"status": "ready"}
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Database unavailable") from exc
    finally:
        db.close()

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/mtd_marathon")

engine = create_engine(DATABASE_URL)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()

class ParticipantModel(Base):
    __tablename__ = "participants"
    
    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    quiz_id = Column(String, index=True)
    usn = Column(String, index=True)
    student_info = Column(JSON)
    answers = Column(JSON, nullable=True)
    score = Column(Integer, default=0)
    total = Column(Integer, default=0)
    percentage = Column(Integer, default=0)
    status = Column(String, default="Joined")
    registered_at = Column(DateTime(timezone=True), nullable=True)
    submitted_at = Column(DateTime(timezone=True), nullable=True)
    submission_date = Column(Date, nullable=True)
    submission_time = Column(Time(timezone=True), nullable=True)

class QuizSessionModel(Base):
    __tablename__ = "quiz_sessions"

    session_id = Column(String, primary_key=True)
    quiz_id = Column(String, nullable=False, index=True)
    host_name = Column(String, nullable=False)
    session_date = Column(Date, nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False)
    started_at = Column(DateTime(timezone=True), nullable=True)
    completed_at = Column(DateTime(timezone=True), nullable=True)
    host_token = Column(String, nullable=True)
    runtime_state = Column(JSON, nullable=True)

Base.metadata.create_all(bind=engine)
existing_participant_columns = {
    column["name"] for column in inspect(engine).get_columns("participants")
}
participant_migrations = {
    "registered_at": "TIMESTAMP WITH TIME ZONE",
    "submitted_at": "TIMESTAMP WITH TIME ZONE",
    "submission_date": "DATE",
    "submission_time": "TIME WITH TIME ZONE",
}
session_migrations = {
    "host_token": "VARCHAR",
    "runtime_state": "JSON",
}
existing_session_columns = {
    column["name"] for column in inspect(engine).get_columns("quiz_sessions")
}
with engine.begin() as connection:
    for column_name, column_type in participant_migrations.items():
        if column_name not in existing_participant_columns:
            connection.execute(text(
                f"ALTER TABLE participants ADD COLUMN {column_name} {column_type}"
            ))
    for column_name, column_type in session_migrations.items():
        if column_name not in existing_session_columns:
            connection.execute(text(
                f"ALTER TABLE quiz_sessions ADD COLUMN {column_name} {column_type}"
            ))
# ===================================================================

active_quizzes = {}
active_sessions = {}
timeline_tasks = {}
QUIZ_FILE = os.path.join(os.path.dirname(__file__), "questions.json")
ALLOWED_HOST_NAMES = {"Nithin", "Maheshwaran", "Raju", "Sunil"}
SESSION_CODE_CHARACTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

def load_quizzes_from_file():
    global active_quizzes
    if os.path.exists(QUIZ_FILE):
        try:
            with open(QUIZ_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                for q_id, questions in data.items():
                    active_quizzes[q_id] = {
                        "quizId": q_id,
                        "questions": questions,
                        "isCompleted": False
                    }
            print(f"Successfully loaded {len(active_quizzes)} quizzes from {QUIZ_FILE}!")
        except Exception as e:
            print(f"Error reading {QUIZ_FILE}: {e}")
    else:
        print(f"Warning: {QUIZ_FILE} not found. No quizzes loaded.")

def hydrate_active_sessions():
    db = SessionLocal()
    try:
        rows = db.query(QuizSessionModel).all()
        for row in rows:
            quiz = active_quizzes.get(row.quiz_id)
            if not quiz:
                continue
            runtime = row.runtime_state or {}
            active_sessions[row.session_id] = {
                "quizId": row.quiz_id,
                "hostName": row.host_name,
                "sessionDate": row.session_date,
                "createdAt": row.created_at,
                "questions": copy.deepcopy(quiz["questions"]),
                "isCompleted": bool(row.completed_at),
                "isStarted": bool(row.started_at),
                "startedAt": row.started_at,
                "completedAt": row.completed_at,
                "hostToken": row.host_token or runtime.get("hostToken") or "",
                "currentQuestionText": runtime.get("currentQuestionText", ""),
                "currentIndex": int(runtime.get("currentIndex", 0)),
                "timerDeadline": runtime.get("timerDeadline"),
                "showResultsButton": bool(runtime.get("showResultsButton", False)),
            }
        print(f"Restored {len(active_sessions)} quiz sessions from PostgreSQL.")
    finally:
        db.close()

class ConnectionManager:
    def __init__(self):
        self.active_connections: dict[str, list[WebSocket]] = {}

    async def connect(self, quiz_id: str, websocket: WebSocket):
        await websocket.accept()
        if quiz_id not in self.active_connections:
            self.active_connections[quiz_id] = []
        self.active_connections[quiz_id].append(websocket)
        print(f"Client connected to room: {quiz_id}")

    def fn_disconnect(self, qid: str, ws: WebSocket):
        if qid in self.active_connections and ws in self.active_connections[qid]:
            self.active_connections[qid].remove(ws)
            print(f"Client disconnected from room: {qid}")

manager = ConnectionManager()

def create_quiz_session(quiz_id: str, host_name: str):
    session_id = "".join(secrets.choice(SESSION_CODE_CHARACTERS) for _ in range(8))
    while session_id in active_sessions:
        session_id = "".join(secrets.choice(SESSION_CODE_CHARACTERS) for _ in range(8))

    host_token = secrets.token_urlsafe(32)
    created_at = datetime.now(timezone.utc)
    active_sessions[session_id] = {
        "quizId": quiz_id,
        "hostName": host_name,
        "sessionDate": created_at.date(),
        "createdAt": created_at,
        "questions": copy.deepcopy(active_quizzes[quiz_id]["questions"]),
        "isCompleted": False,
        "isStarted": False,
        "startedAt": None,
        "completedAt": None,
        "hostToken": host_token,
        "currentQuestionText": "",
        "currentIndex": 0,
        "timerDeadline": None,
        "showResultsButton": False,
    }
    return session_id, host_token

def utc_datetime(value: datetime | None):
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)

def participant_result(participant: ParticipantModel):
    submitted_at = utc_datetime(participant.submitted_at)
    return {
        "student": participant.student_info,
        "score": participant.score,
        "total": participant.total,
        "percentage": participant.percentage,
        "answers": participant.answers or {},
        "registeredAt": utc_datetime(participant.registered_at).isoformat()
            if participant.registered_at else None,
        "submittedAt": submitted_at.isoformat() if submitted_at else None,
        "submissionDate": participant.submission_date.isoformat()
            if participant.submission_date else submitted_at.date().isoformat()
            if submitted_at else None,
        "submissionTime": participant.submission_time.isoformat()
            if participant.submission_time else submitted_at.time().isoformat()
            if submitted_at else None,
    }

def quiz_session_result(session_id: str, session: dict):
    return {
        "sessionId": session_id,
        "quizId": session["quizId"],
        "hostName": session["hostName"],
        "sessionDate": session["sessionDate"].isoformat(),
        "createdAt": utc_datetime(session["createdAt"]).isoformat(),
        "startedAt": utc_datetime(session["startedAt"]).isoformat()
            if session["startedAt"] else None,
        "completedAt": utc_datetime(session["completedAt"]).isoformat()
            if session["completedAt"] else None,
    }

def persist_session_timestamps(session_id: str, **timestamps):
    db = SessionLocal()
    try:
        quiz_session = db.query(QuizSessionModel).filter_by(session_id=session_id).first()
        if quiz_session:
            for field, value in timestamps.items():
                setattr(quiz_session, field, value)
            db.commit()
    finally:
        db.close()

def session_runtime_state(session_id: str, session: dict):
    deadline = session.get("timerDeadline")
    if isinstance(deadline, datetime):
        deadline = deadline.isoformat()
    return {
        "hostToken": session["hostToken"],
        "currentQuestionText": session["currentQuestionText"],
        "currentIndex": session["currentIndex"],
        "timerDeadline": deadline,
        "showResultsButton": session["showResultsButton"],
    }

def persist_session_state(session_id: str, **timestamps):
    session = active_sessions.get(session_id)
    if not session:
        return
    db = SessionLocal()
    try:
        quiz_session = db.query(QuizSessionModel).filter_by(session_id=session_id).first()
        if quiz_session:
            for field, value in timestamps.items():
                setattr(quiz_session, field, value)
            quiz_session.runtime_state = session_runtime_state(session_id, session)
            db.commit()
    finally:
        db.close()

def require_host_session(session_id: str, host_token: str | None):
    session = active_sessions.get(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Quiz session not found")
    if not host_token or not secrets.compare_digest(host_token, session["hostToken"]):
        raise HTTPException(status_code=403, detail="Host authorization required")
    return session

def compute_participant_score(quiz, student_answers):
    score = 0
    questions = quiz["questions"]
    total_questions = len(questions)

    for index, q in enumerate(questions):
        ans_key = str(index)
        student_choice = student_answers.get(ans_key, [])
        correct_ans = q["correct_answer"]

        if q["type"] == "radio":
            if str(student_choice).strip().lower() == str(correct_ans).strip().lower():
                score += 1
        elif q["type"] == "checkbox":
            if isinstance(student_choice, list):
                student_set = {str(x).strip().lower() for x in student_choice}
                correct_set = {str(x).strip().lower() for x in correct_ans.split(",")}
                if student_set == correct_set:
                    score += 1

    percentage = round((score / total_questions) * 100, 2) if total_questions > 0 else 0.0
    return score, total_questions, percentage

def validate_student_details(student_data):
    if not isinstance(student_data, dict):
        raise HTTPException(status_code=422, detail="Student details are required")

    required_text = ("email", "username", "usn", "college", "semester", "phone", "hostName")
    if any(field not in student_data for field in required_text):
        raise HTTPException(status_code=422, detail="Complete student details are required")

    name_regex = r"^[A-Za-z\s]+$"
    email_regex = r"^[^\s@]+@[^\s@]+\.[^\s@]+$"
    phone_regex = r"^[6-9]\d{9}$"

    email = str(student_data["email"]).strip()
    username = str(student_data["username"]).strip()
    usn = str(student_data["usn"]).strip().upper()
    college = str(student_data["college"]).strip()
    phone = str(student_data["phone"]).strip()
    semester = str(student_data["semester"]).strip()
    host_name = str(student_data["hostName"]).strip()

    import re
    if not re.match(name_regex, username) or not username:
        raise HTTPException(status_code=422, detail="Invalid full name")
    if not re.match(email_regex, email):
        raise HTTPException(status_code=422, detail="Invalid email address")
    if not re.match(r"^[A-Za-z0-9-]{3,30}$", usn):
        raise HTTPException(status_code=422, detail="Invalid USN")
    if not re.match(name_regex, college) or not college:
        raise HTTPException(status_code=422, detail="Invalid college name")
    if not re.match(phone_regex, phone):
        raise HTTPException(status_code=422, detail="Invalid phone number")
    if not semester.isdigit() or not 1 <= int(semester) <= 8:
        raise HTTPException(status_code=422, detail="Invalid semester")
    if host_name not in ALLOWED_HOST_NAMES:
        raise HTTPException(status_code=422, detail="Select a valid host")

    return {
        "email": email,
        "username": username,
        "usn": usn,
        "college": college,
        "semester": semester,
        "phone": phone,
        "hostName": host_name,
    }

def validate_answers(session, answers_map):
    if not isinstance(answers_map, dict):
        raise HTTPException(status_code=422, detail="Answers must be an object")
    validated = {}
    questions = session["questions"]
    for key, value in answers_map.items():
        if not isinstance(key, str) or not key.isdigit():
            raise HTTPException(status_code=422, detail="Invalid answer index")
        index = int(key)
        if index < 0 or index >= len(questions):
            raise HTTPException(status_code=422, detail="Answer is outside the quiz")
        question = questions[index]
        options = {str(option) for option in question["options"]}
        if question["type"] == "radio":
            if value is not None and str(value) not in options:
                raise HTTPException(status_code=422, detail="Invalid radio answer")
            if value is not None:
                validated[key] = str(value)
        elif question["type"] == "checkbox":
            if not isinstance(value, list):
                raise HTTPException(status_code=422, detail="Checkbox answers must be a list")
            if any(str(option) not in options for option in value):
                raise HTTPException(status_code=422, detail="Invalid checkbox answer")
            validated[key] = [str(option) for option in value]
    return validated

@app.post("/api/sessions")
def create_session(data: dict):
    quiz_id = data.get("quizId")
    if not quiz_id or quiz_id not in active_quizzes:
        raise HTTPException(status_code=404, detail="Quiz ID not found")
    host_name = data.get("hostName")
    if not isinstance(host_name, str) or host_name not in ALLOWED_HOST_NAMES:
        raise HTTPException(
            status_code=422,
            detail="Host name must be Nithin, Maheshwaran, Raju, or Sunil",
        )

    session_id, host_token = create_quiz_session(quiz_id, host_name)
    session = active_sessions[session_id]
    db = SessionLocal()
    try:
        db.add(QuizSessionModel(
            session_id=session_id,
            quiz_id=quiz_id,
            host_name=host_name,
            session_date=session["sessionDate"],
            created_at=session["createdAt"],
            host_token=host_token,
            runtime_state=session_runtime_state(session_id, session),
        ))
        db.commit()
    except Exception:
        active_sessions.pop(session_id, None)
        raise
    finally:
        db.close()
    return {
        "success": True,
        "sessionId": session_id,
        "hostToken": host_token,
        "session": quiz_session_result(session_id, session),
    }

@app.post("/api/evaluate-quiz")
def evaluate_quiz(data: dict, host_token: str | None = Header(default=None, alias="X-Host-Token")):
    session_id = data.get("sessionId")
    session = require_host_session(session_id, host_token)

    db = SessionLocal()
    try:
        participants = db.query(ParticipantModel).filter_by(quiz_id=session_id).all()

        for p in participants:
            answers = p.answers or {}
            score, total, percentage = compute_participant_score(session, answers)
            
            p.score = score
            p.total = total
            p.percentage = percentage
        db.commit()

        return {
            "success": True,
            "session": quiz_session_result(session_id, session),
            "results": [participant_result(p) for p in participants],
        }
    finally:
        db.close()

@app.get("/api/get-results/{session_id}")
def get_quiz_results(session_id: str, host_token: str | None = Header(default=None, alias="X-Host-Token")):
    session = require_host_session(session_id, host_token)

    db = SessionLocal()
    try:
        participants = db.query(ParticipantModel).filter_by(quiz_id=session_id).all()

        for p in participants:
            answers = p.answers or {}
            score, total, percentage = compute_participant_score(session, answers)

            p.score = score
            p.total = total
            p.percentage = percentage
        db.commit()

        return {
            "success": True,
            "session": quiz_session_result(session_id, session),
            "results": [participant_result(p) for p in participants],
        }
    finally:
        db.close()

async def start_quiz_timeline(session_id: str, resume: bool = False):
    if session_id in timeline_tasks and timeline_tasks[session_id].get("running"):
        return
    session = active_sessions.get(session_id)
    if not session:
        print(f"Quiz session {session_id} not found for timeline start.")
        return
    if session["isCompleted"]:
        return
    if not resume:
        session["isStarted"] = True
        session["startedAt"] = datetime.now(timezone.utc)
        persist_session_state(session_id, started_at=session["startedAt"])
    timeline_tasks[session_id] = {"running": True}
    questions = session["questions"]
    total_q = len(questions)
    
    print(f">>> STARTING QUIZ TIMELINE FOR ROOM: {session_id} ({total_q} questions) <<<")

    # Safe broadcast helper that drops dead connections automatically
    async def safe_broadcast(payload_dict):
        message = json.dumps(payload_dict)
        connections = list(manager.active_connections.get(session_id, []))
        for conn in connections:
            try:
                await conn.send_text(message)
            except Exception:
                manager.fn_disconnect(session_id, conn)

    # 1. Send shuffled questions individually per connected client
    connections = list(manager.active_connections.get(session_id, []))
    for conn in connections:
        client_questions = []
        for q in questions:
            q_copy = q.copy()
            options = list(q_copy["options"])
            random.shuffle(options)
            q_copy["options"] = options
            client_questions.append(q_copy)
        try:
            await conn.send_text(json.dumps({
                "type": "quiz_started",
                "questions": client_questions
            }))
        except Exception:
            manager.fn_disconnect(session_id, conn)

    # 2. Iterate through questions and sync timers
    start_index = session["currentIndex"] if resume else 0
    resume_deadline_used = False
    for index, current_q in enumerate(questions[start_index:], start=start_index):
        duration = current_q["timer_seconds"]
        session["currentQuestionText"] = current_q["question_text"]
        session["currentIndex"] = index
        deadline = datetime.now(timezone.utc)
        if resume and not resume_deadline_used and session.get("timerDeadline"):
            try:
                deadline = datetime.fromisoformat(str(session["timerDeadline"]))
                if deadline.tzinfo is None:
                    deadline = deadline.replace(tzinfo=timezone.utc)
                resume_deadline_used = True
            except ValueError:
                deadline = datetime.now(timezone.utc)
        else:
            deadline = datetime.now(timezone.utc).replace(microsecond=0)
            deadline = deadline.fromtimestamp(deadline.timestamp() + duration, timezone.utc)
        session["timerDeadline"] = deadline
        persist_session_state(session_id)
        host_payload = {
            "type": "host_question_sync",
            "question_text": current_q["question_text"],
            "timer_seconds": duration,
            "index": index,
            "total": total_q
        }
        await safe_broadcast(host_payload)
        remaining = max(0, (deadline - datetime.now(timezone.utc)).total_seconds())
        await asyncio.sleep(remaining)

    session["isCompleted"] = True
    session["completedAt"] = datetime.now(timezone.utc)
    persist_session_state(session_id, completed_at=session["completedAt"])
    session["currentQuestionText"] = ""
    session["timerEndsAt"] = None
    await safe_broadcast({
        "type": "host_quiz_completed_display",
        "duration": 10
    })
    
    await asyncio.sleep(10)

    await safe_broadcast({
        "type": "enable_results_button"
    })
    session["showResultsButton"] = True
    persist_session_state(session_id)
    timeline_tasks.pop(session_id, None)

@app.websocket("/ws/{session_id}")
async def websocket_endpoint(websocket: WebSocket, session_id: str):
    session = active_sessions.get(session_id)
    if not session:
        await websocket.accept()
        await websocket.send_text(json.dumps({"type": "error", "message": "Invalid Quiz session"}))
        await websocket.close()
        return

    await manager.connect(session_id, websocket)
    student_usn = None
    student_data = {}
    is_host = False
    db = SessionLocal()

    try:
        while True:
            data_raw = await websocket.receive_text()
            data = json.loads(data_raw)
            event_type = data.get("type")

            if event_type == "join_quiz":
                if data.get("role") == "host":
                    provided_token = data.get("hostToken", "")
                    if not isinstance(provided_token, str) or not secrets.compare_digest(
                        provided_token, session["hostToken"]
                    ):
                        await websocket.send_text(json.dumps({
                            "type": "error",
                            "message": "Host authorization required"
                        }))
                        manager.fn_disconnect(session_id, websocket)
                        await websocket.close()
                        break
                    is_host = True
                    timer_seconds = 0
                    if session.get("timerDeadline"):
                        try:
                            deadline = datetime.fromisoformat(str(session["timerDeadline"]))
                            if deadline.tzinfo is None:
                                deadline = deadline.replace(tzinfo=timezone.utc)
                            timer_seconds = max(0, int((deadline - datetime.now(timezone.utc)).total_seconds() + 0.999))
                        except ValueError:
                            timer_seconds = 0
                    await websocket.send_text(json.dumps({
                        "type": "host_session_state",
                        "isStarted": session["isStarted"],
                        "isCompleted": session["isCompleted"],
                        "showResultsButton": session["showResultsButton"],
                        "session": quiz_session_result(session_id, session),
                        "question_text": session["currentQuestionText"],
                        "timer_seconds": timer_seconds,
                        "index": session["currentIndex"],
                        "total": len(session["questions"]),
                    }))
                    continue

                try:
                    student_data = validate_student_details(data.get("studentData", {}))
                except HTTPException as exc:
                    await websocket.send_text(json.dumps({
                        "type": "error",
                        "message": exc.detail,
                    }))
                    continue
                if student_data["hostName"] != session["hostName"]:
                    await websocket.send_text(json.dumps({
                        "type": "error",
                        "message": "The selected host does not match this room. Check the room code and host name.",
                    }))
                    manager.fn_disconnect(session_id, websocket)
                    await websocket.close()
                    break
                student_usn = student_data["usn"]

                existing = db.query(ParticipantModel).filter_by(quiz_id=session_id, usn=student_usn).first()
                if not existing:
                    existing = ParticipantModel(
                        quiz_id=session_id,
                        usn=student_usn,
                        student_info=student_data,
                        status="Joined",
                        registered_at=datetime.now(timezone.utc),
                        answers={},
                    )
                    db.add(existing)
                    db.commit()
                    print(f"Participant {student_usn} recorded in PostgreSQL for session: {session_id}.")
                else:
                    existing.student_info = student_data
                    db.commit()

                submitted = existing.submitted_at is not None or existing.status == "Completed"
                join_payload = {
                    "type": "student_join_state",
                    "isStarted": session["isStarted"],
                    "isCompleted": session["isCompleted"],
                    "answers": existing.answers or {},
                    "submitted": submitted,
                    "submission": participant_result(existing) if submitted else None,
                }
                if session["isStarted"]:
                    join_payload["questions"] = copy.deepcopy(session["questions"])
                await websocket.send_text(json.dumps(join_payload))

            elif event_type == "start_quiz_sequence":
                if is_host and not session["isStarted"] and session_id not in timeline_tasks:
                    timeline_tasks[session_id] = {"running": False}
                    asyncio.create_task(start_quiz_timeline(session_id))

            elif event_type == "save_answers":
                if student_usn:
                    participant = db.query(ParticipantModel).filter_by(
                        quiz_id=session_id,
                        usn=student_usn,
                    ).first()
                    if participant and not participant.submitted_at and participant.status != "Completed":
                        try:
                            participant.answers = validate_answers(session, data.get("answersMap", {}))
                            db.commit()
                        except HTTPException:
                            pass

            elif event_type == "submit_answer":
                if not student_usn:
                    await websocket.send_text(json.dumps({
                        "type": "error",
                        "message": "Join the quiz before submitting",
                    }))
                    continue
                if not session["isStarted"]:
                    await websocket.send_text(json.dumps({
                        "type": "error",
                        "message": "Submission is only allowed after the quiz starts",
                    }))
                    continue
                participant = db.query(ParticipantModel).filter_by(quiz_id=session_id, usn=student_usn).first()
                if participant and (participant.submitted_at or participant.status == "Completed"):
                    await websocket.send_text(json.dumps({
                        "type": "submission_saved",
                        **participant_result(participant),
                    }))
                    continue
                try:
                    answers_map = validate_answers(session, data.get("answersMap", {}))
                except HTTPException as exc:
                    await websocket.send_text(json.dumps({
                        "type": "error",
                        "message": exc.detail,
                    }))
                    continue

                score, total, percentage = compute_participant_score(session, answers_map)
                submitted_at = datetime.now(timezone.utc)

                if participant:
                    participant.answers = answers_map
                    participant.score = score
                    participant.total = total
                    participant.percentage = percentage
                    participant.status = "Completed"
                    participant.submitted_at = submitted_at
                    participant.submission_date = submitted_at.date()
                    participant.submission_time = submitted_at.timetz()
                    db.commit()
                else:
                    participant = ParticipantModel(
                        quiz_id=session_id,
                        usn=student_usn,
                        student_info=student_data,
                        answers=answers_map,
                        score=score,
                        total=total,
                        percentage=percentage,
                        status="Completed",
                        registered_at=submitted_at,
                        submitted_at=submitted_at,
                        submission_date=submitted_at.date(),
                        submission_time=submitted_at.timetz(),
                    )
                    db.add(participant)
                    db.commit()
                await websocket.send_text(json.dumps({
                    "type": "submission_saved",
                    **participant_result(participant),
                }))

    except WebSocketDisconnect:
        manager.fn_disconnect(session_id, websocket)
    finally:
        db.close()

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 10000))
    uvicorn.run("server:app", host="0.0.0.0", port=port)
