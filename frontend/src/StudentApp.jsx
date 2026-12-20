import React, { useState, useRef, useEffect } from 'react';

const WS_URL = import.meta.env.VITE_WS_URL || "ws://localhost:10000";
const HOST_NAMES = ['Nithin', 'Maheshwaran', 'Raju', 'Sunil'];

export default function StudentApp() {
  const [joined, setJoined] = useState(false);
  const [quizId, setQuizId] = useState('');
  const [student, setStudent] = useState({
    email: '',
    username: '',
    usn: '',
    college: '',
    semester: '',
    phone: '',
    hostName: ''
  });

  const [quizStarted, setQuizStarted] = useState(false);
  const [questions, setQuestions] = useState([]);
  const [answersMap, setAnswersMap] = useState({});
  const [submitted, setSubmitted] = useState(false);
  const [submissionPending, setSubmissionPending] = useState(false);
  const [submissionError, setSubmissionError] = useState('');
  const [submissionInfo, setSubmissionInfo] = useState(null);
  const wsRef = useRef(null);
  const answersMapRef = useRef({});
  const submittedRef = useRef(false);
  const submissionPendingRef = useRef(false);
  const studentJoinedRef = useRef(false);
  const shouldReconnectRef = useRef(true);
  const reconnectTimerRef = useRef(null);
  const sessionRef = useRef('');
  const studentRef = useRef(student);

  const submitAnswers = () => {
    if (submittedRef.current || submissionPendingRef.current) {
      return;
    }
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      setSubmissionError("Submission could not be saved because the server connection is unavailable.");
      return;
    }

    submissionPendingRef.current = true;
    setSubmissionPending(true);
    setSubmissionError('');
    try {
      wsRef.current.send(JSON.stringify({
        type: 'submit_answer',
        answersMap: answersMapRef.current
      }));
    } catch (error) {
      submissionPendingRef.current = false;
      setSubmissionPending(false);
      setSubmissionError("Submission could not be sent. Please try again.");
      console.error("Error sending quiz submission:", error);
    }
  };

  const connectToSession = (targetSessionId, studentData) => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    shouldReconnectRef.current = true;
    studentJoinedRef.current = false;
    const websocket = new WebSocket(`${WS_URL}/ws/${encodeURIComponent(targetSessionId)}`);
    wsRef.current = websocket;

    websocket.onopen = () => {
      websocket.send(JSON.stringify({
        type: 'join_quiz',
        studentData,
      }));
      setJoined(true);
    };

    websocket.onerror = () => {
      setSubmissionError("Could not connect to the backend server.");
    };

    websocket.onmessage = (event) => {
      let data;
      try {
        data = JSON.parse(event.data);
      } catch (error) {
        console.error("Invalid WebSocket response:", error);
        return;
      }
      if (data.type === 'error') {
        setSubmissionError(data.message);
        if (!studentJoinedRef.current) {
          shouldReconnectRef.current = false;
          localStorage.removeItem("mtd_student_session");
          setJoined(false);
          if (wsRef.current === websocket) {
            wsRef.current = null;
          }
          websocket.close();
        }
        return;
      }
      if (data.type === 'quiz_started') {
        setQuestions(data.questions);
        setQuizStarted(true);
      } else if (data.type === 'student_join_state') {
        studentJoinedRef.current = true;
        setSubmissionError('');
        setQuestions(data.questions || []);
        setQuizStarted(Boolean(data.isStarted || data.isCompleted));
        const serverAnswers = data.answers || {};
        const recoveredAnswers = { ...serverAnswers, ...answersMapRef.current };
        answersMapRef.current = recoveredAnswers;
        setAnswersMap(recoveredAnswers);
        if (data.submitted) {
          submittedRef.current = true;
          submissionPendingRef.current = false;
          setSubmissionPending(false);
          setSubmissionInfo(data.submission);
          setSubmitted(true);
        } else if (data.isCompleted) {
          submitAnswers();
        } else if (
          websocket.readyState === WebSocket.OPEN &&
          JSON.stringify(recoveredAnswers) !== JSON.stringify(serverAnswers)
        ) {
          websocket.send(JSON.stringify({
            type: 'save_answers',
            answersMap: recoveredAnswers,
          }));
        }
        localStorage.setItem("mtd_student_answers", JSON.stringify(recoveredAnswers));
      } else if (data.type === 'host_quiz_completed_display') {
        submitAnswers();
      } else if (data.type === 'submission_saved') {
        submittedRef.current = true;
        submissionPendingRef.current = false;
        setSubmissionPending(false);
        setSubmissionInfo(data);
        setSubmitted(true);
      }
    };

    websocket.onclose = () => {
      if (submissionPendingRef.current && !submittedRef.current) {
        submissionPendingRef.current = false;
        setSubmissionPending(false);
        setSubmissionError("Connection closed before the server confirmed your submission. Reconnecting...");
      }
      if (shouldReconnectRef.current && !submittedRef.current && sessionRef.current && studentRef.current) {
        reconnectTimerRef.current = setTimeout(() => {
          connectToSession(sessionRef.current, studentRef.current);
        }, 1500);
      }
    };
  };

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("mtd_student_session") || "null");
      if (saved?.sessionId && saved?.student) {
        sessionRef.current = saved.sessionId;
        studentRef.current = saved.student;
        setQuizId(saved.sessionId);
        setStudent(saved.student);
        const savedAnswers = JSON.parse(localStorage.getItem("mtd_student_answers") || "{}");
        answersMapRef.current = savedAnswers;
        setAnswersMap(savedAnswers);
        connectToSession(saved.sessionId, saved.student);
      }
    } catch (error) {
      console.warn("Could not restore the saved student session:", error);
    }
    return () => {
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (wsRef.current) wsRef.current.close();
    };
  }, []);

  const handleJoin = (e) => {
    e.preventDefault();
    if (!quizId.trim()) {
      alert("Please enter a Quiz ID.");
      return;
    }

    // STRICT VALIDATION RULES
    const nameRegex = /^[A-Za-z\s]+$/;
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const phoneRegex = /^[6-9]\d{9}$/;

    if (!nameRegex.test(student.username.trim())) {
      alert("Error: Full Name should only include alphabets and spaces.");
      return;
    }

    if (!emailRegex.test(student.email.trim())) {
      alert("Error: Please enter a valid email format.");
      return;
    }

    const semNum = Number(student.semester);
    if (isNaN(semNum) || semNum < 1 || semNum > 8) {
      alert("Error: Semester must be a number between 1 and 8.");
      return;
    }

    if (!nameRegex.test(student.college.trim())) {
      alert("Error: College Name should only include alphabets and spaces.");
      return;
    }

    if (!phoneRegex.test(student.phone.trim())) {
      alert("Error: Phone number must be strictly 10 digits and start with 6, 7, 8, or 9.");
      return;
    }

    const normalizedStudent = {
      ...student,
      usn: student.usn.trim().toUpperCase(),
      semester: String(Number(student.semester)),
      hostName: student.hostName.trim(),
    };
    answersMapRef.current = {};
    setAnswersMap({});
    localStorage.removeItem("mtd_student_answers");
    setSubmissionError('');
    sessionRef.current = quizId.trim();
    studentRef.current = normalizedStudent;
    setStudent(normalizedStudent);
    localStorage.setItem("mtd_student_session", JSON.stringify({
      sessionId: sessionRef.current,
      student: normalizedStudent,
    }));
    connectToSession(sessionRef.current, normalizedStudent);
  };

  const changeRoom = () => {
    shouldReconnectRef.current = false;
    studentJoinedRef.current = false;
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (wsRef.current) {
      const websocket = wsRef.current;
      wsRef.current = null;
      websocket.close();
    }
    sessionRef.current = '';
    setQuizId('');
    setJoined(false);
    setQuizStarted(false);
    setQuestions([]);
    setAnswersMap({});
    setSubmissionError('');
    setSubmitted(false);
    setSubmissionPending(false);
    setSubmissionInfo(null);
    answersMapRef.current = {};
    submittedRef.current = false;
    submissionPendingRef.current = false;
    localStorage.removeItem("mtd_student_session");
    localStorage.removeItem("mtd_student_answers");
  };

  const handleAnswerChange = (qIndex, option, type) => {
    let updatedAnswers;
    if (type === 'radio') {
      updatedAnswers = { ...answersMapRef.current, [qIndex]: option };
      answersMapRef.current = updatedAnswers;
      setAnswersMap(updatedAnswers);
    } else {
      const current = answersMapRef.current[qIndex] || [];
      const updated = current.includes(option) ? current.filter(x => x !== option) : [...current, option];
      updatedAnswers = { ...answersMapRef.current, [qIndex]: updated };
      answersMapRef.current = updatedAnswers;
      setAnswersMap(updatedAnswers);
    }
    localStorage.setItem("mtd_student_answers", JSON.stringify(updatedAnswers));
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({
        type: 'save_answers',
        answersMap: updatedAnswers,
      }));
    }
  };

  const handleManualSubmit = (e) => {
    e.preventDefault();
    submitAnswers();
  };

  const answeredCount = questions.filter((question, index) => {
    const answer = answersMap[index];
    return question.type === 'radio' ? Boolean(answer) : Array.isArray(answer) && answer.length > 0;
  }).length;

  if (!joined) {
    return (
      <main className="relative min-h-screen overflow-hidden px-4 py-8 text-slate-100 sm:px-6 lg:flex lg:items-center lg:justify-center">
        <div className="pointer-events-none absolute -left-32 -top-32 h-80 w-80 rounded-full bg-emerald-500/10 blur-3xl"></div>
        <div className="pointer-events-none absolute -bottom-32 -right-32 h-80 w-80 rounded-full bg-indigo-500/10 blur-3xl"></div>

        <section className="relative mx-auto grid w-full max-w-5xl overflow-hidden rounded-[2rem] border border-slate-700/80 bg-slate-900/80 shadow-[0_30px_100px_-35px_rgba(0,0,0,0.9)] backdrop-blur-xl lg:grid-cols-[0.85fr_1.15fr]">
          <aside className="relative hidden overflow-hidden border-r border-slate-700/70 p-10 lg:block">
            <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_left,rgba(16,185,129,0.18),transparent_55%)]"></div>
            <div className="relative flex h-full flex-col">
              <div>
                <div className="mb-8 inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-400 text-xl font-black text-slate-950 shadow-lg shadow-emerald-500/20">M</div>
                <p className="mb-3 text-xs font-bold uppercase tracking-[0.35em] text-emerald-400">Student portal</p>
                <h1 className="text-4xl font-black leading-tight text-white">Ready for the<br /><span className="text-emerald-400">Marathon?</span></h1>
                <p className="mt-5 max-w-sm leading-7 text-slate-400">Join the live room, answer every question, and submit your final score sheet.</p>
              </div>
              <div className="mt-auto space-y-3 text-sm text-slate-300">
                <div className="flex items-center gap-3"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400">1</span>Enter your session code</div>
                <div className="flex items-center gap-3"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400">2</span>Complete your details</div>
                <div className="flex items-center gap-3"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400">3</span>Wait for the host</div>
              </div>
            </div>
          </aside>

          <div className="p-6 sm:p-8 lg:p-10">
            <div className="mb-7 lg:hidden">
              <p className="text-xs font-bold uppercase tracking-[0.28em] text-emerald-400">MTD Marathon</p>
              <h1 className="mt-2 text-2xl font-black text-white">Student Assessment</h1>
            </div>
            <form onSubmit={handleJoin} className="space-y-4">
              <div>
                <label className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-400">Session room code</label>
                <input type="text" value={quizId} onChange={e => setQuizId(e.target.value)} required className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-4 py-3.5 text-sm uppercase tracking-[0.18em] outline-none transition placeholder:text-slate-600 focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10" placeholder="Enter code" />
              </div>
              <div>
                <label htmlFor="hostName" className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-400">Host name</label>
                <select id="hostName" value={student.hostName} onChange={e => setStudent({...student, hostName: e.target.value})} required className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-4 py-3.5 text-sm outline-none transition focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10">
                  <option value="">Select your host</option>
                  {HOST_NAMES.map(name => <option key={name} value={name}>{name}</option>)}
                </select>
              </div>
              <div>
                <label className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-400">Email address</label>
                <input type="email" value={student.email} onChange={e => setStudent({...student, email: e.target.value})} required className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-4 py-3.5 text-sm outline-none transition placeholder:text-slate-600 focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10" placeholder="you@example.com" />
              </div>
              <div>
                <label className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-400">Full name</label>
                <input type="text" value={student.username} onChange={e => setStudent({...student, username: e.target.value})} required className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-4 py-3.5 text-sm outline-none transition placeholder:text-slate-600 focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10" placeholder="Your full name" />
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-400">USN</label>
                  <input type="text" value={student.usn} onChange={e => setStudent({...student, usn: e.target.value})} required className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-4 py-3.5 text-sm uppercase outline-none transition placeholder:text-slate-600 focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10" placeholder="Student USN" />
                </div>
                <div>
                  <label className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-400">Semester</label>
                  <input type="number" min="1" max="8" value={student.semester} onChange={e => setStudent({...student, semester: e.target.value})} required className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-4 py-3.5 text-sm outline-none transition placeholder:text-slate-600 focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10" placeholder="1–8" />
                </div>
              </div>
              <div>
                <label className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-400">College name</label>
                <input type="text" value={student.college} onChange={e => setStudent({...student, college: e.target.value})} required className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-4 py-3.5 text-sm outline-none transition placeholder:text-slate-600 focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10" placeholder="Your college" />
              </div>
              <div>
                <label className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-400">Phone number</label>
                <input type="tel" maxLength="10" value={student.phone} onChange={e => setStudent({...student, phone: e.target.value})} required className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-4 py-3.5 text-sm outline-none transition placeholder:text-slate-600 focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10" placeholder="10-digit mobile number" />
              </div>
              {submissionError && <p role="alert" className="text-sm text-red-400">{submissionError}</p>}
              <button type="submit" className="mt-2 w-full cursor-pointer rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 px-5 py-4 font-bold text-slate-950 shadow-lg shadow-emerald-500/15 transition hover:-translate-y-0.5 hover:brightness-110 active:translate-y-0">
                Join assessment
              </button>
            </form>
          </div>
        </section>
      </main>
    );
  }

  if (submitted) {
    return (
      <main className="min-h-screen px-4 text-slate-100 flex items-center justify-center">
        <section className="w-full max-w-md rounded-[2rem] border border-emerald-500/30 bg-slate-900/90 p-8 text-center shadow-[0_30px_100px_-40px_rgba(16,185,129,0.35)] backdrop-blur-xl">
          <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full border border-emerald-400/30 bg-emerald-500/15 text-3xl font-black text-emerald-400 shadow-lg shadow-emerald-500/10">✓</div>
          <p className="mt-6 text-xs font-bold uppercase tracking-[0.28em] text-emerald-400">Submission complete</p>
          <h2 className="mt-2 text-3xl font-black text-white">Successfully Submitted!</h2>
          <p className="mx-auto mt-3 max-w-xs text-sm leading-6 text-slate-400">Your answer sheet has been synchronized safely with the quiz server.</p>
          {submissionInfo?.submittedAt && (
            <div className="mt-6 rounded-xl border border-slate-700 bg-slate-950/60 px-4 py-3 text-xs text-slate-400">
              Submitted {new Date(submissionInfo.submittedAt).toLocaleString()}
            </div>
          )}
        </section>
      </main>
    );
  }

  if (!quizStarted) {
    return (
      <main className="relative min-h-screen overflow-hidden px-4 text-slate-100 flex items-center justify-center">
        <div className="absolute h-64 w-64 rounded-full bg-emerald-500/10 blur-3xl"></div>
        <section className="relative w-full max-w-md rounded-[2rem] border border-slate-700/80 bg-slate-900/90 p-8 text-center shadow-[0_30px_100px_-40px_rgba(16,185,129,0.25)] backdrop-blur-xl">
          <div className="mx-auto h-14 w-14 rounded-full border-2 border-slate-700 border-t-emerald-400 animate-spin"></div>
          <p className="mt-6 text-xs font-bold uppercase tracking-[0.28em] text-emerald-400">Session connected</p>
          <h3 className="mt-2 text-2xl font-black text-white">Waiting for host to start</h3>
          <p className="mt-3 text-sm leading-6 text-slate-400">Room code: <span className="font-bold tracking-wider text-slate-200">{quizId}</span></p>
          <p className="mt-2 text-sm leading-6 text-slate-400">Keep this window open. The questions will appear automatically.</p>
          <div className="mt-6 flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-950/60 px-4 py-3">
            <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.8)]"></span>
            <span className="text-xs font-bold text-slate-300">Live room</span>
          </div>
          {submissionError && <p role="alert" className="mt-4 text-sm text-red-400">{submissionError}</p>}
          <button type="button" onClick={changeRoom} className="mt-5 text-sm font-bold text-emerald-300 hover:text-emerald-200">
            Wrong room? Enter a different code
          </button>
        </section>
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-[radial-gradient(circle_at_top,rgba(16,185,129,0.10),transparent_30rem)] text-slate-100 py-8 px-4 flex justify-center sm:py-10">
      <div className="max-w-3xl w-full space-y-5">
        <header className="sticky top-3 z-20 rounded-2xl border border-slate-700/80 bg-slate-900/90 p-4 shadow-xl backdrop-blur-xl sm:p-5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.28em] text-emerald-400">MTD Marathon</p>
              <h1 className="mt-1 text-base font-black text-white sm:text-lg">Answer sheet</h1>
            </div>
            <div className="text-right">
              <span className="inline-flex items-center gap-2 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-3 py-1.5 text-xs font-bold text-emerald-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400"></span>
                Live
              </span>
              <p className="mt-1 text-xs text-slate-500">{answeredCount} / {questions.length} answered</p>
            </div>
          </div>
          <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-300 transition-all duration-300"
              style={{ width: `${questions.length ? (answeredCount / questions.length) * 100 : 0}%` }}
            ></div>
          </div>
        </header>

        <form onSubmit={handleManualSubmit} className="space-y-4">
          {questions.map((q, qIndex) => {
            const isRadio = q.type === 'radio';
            return (
              <div key={qIndex} className="rounded-2xl border border-slate-700/80 bg-slate-900/75 p-5 shadow-[0_16px_45px_-35px_rgba(0,0,0,0.9)] backdrop-blur sm:p-6 space-y-4">
                <div className="flex items-start gap-4 border-b border-slate-700/70 pb-4">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-emerald-500/20 bg-emerald-500/10 text-sm font-black text-emerald-400">
                    {qIndex + 1}
                  </div>
                  <div>
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-400">Question {qIndex + 1}</span>
                    <div className="mt-1 text-sm leading-6 text-white">
                      {isRadio ? "Select the correct answer" : "Select all correct answers"}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  {q.options.map((opt, oIndex) => {
                    const isChecked = isRadio 
                      ? answersMap[qIndex] === opt 
                      : (answersMap[qIndex] || []).includes(opt);

                    return (
                      <label 
                        key={oIndex} 
                        className={`flex items-center rounded-xl border p-4 cursor-pointer transition-all duration-200 ${
                          isChecked 
                            ? 'border-emerald-400/70 bg-emerald-500/15 text-emerald-100 shadow-[0_8px_30px_-20px_rgba(16,185,129,0.9)]' 
                            : 'border-slate-700/80 bg-slate-950/50 text-slate-300 hover:border-slate-600 hover:bg-slate-800/70'
                        }`}
                      >
                        <input 
                          type={q.type} 
                          name={`question-${qIndex}`}
                          value={opt}
                          checked={isChecked}
                          onChange={() => handleAnswerChange(qIndex, opt, q.type)}
                          className="mr-3 h-4 w-4 accent-emerald-500"
                        />
                        <span className="text-sm font-medium">{opt}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}

          <button 
            type="submit" 
            disabled={submissionPending}
            className="w-full cursor-pointer rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 p-4 text-base font-black text-slate-950 shadow-lg shadow-emerald-500/15 transition hover:-translate-y-0.5 hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submissionPending ? "Saving submission..." : "Submit Final Answer Sheet"}
          </button>
          {submissionError && <p role="alert" className="text-center text-sm text-red-400">{submissionError}</p>}
        </form>
      </div>
    </div>
  );
}
