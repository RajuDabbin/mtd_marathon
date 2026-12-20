import React, { useState, useEffect, useRef } from 'react';

const BACKEND_WS_URL = import.meta.env.VITE_WS_URL || 'ws://localhost:10000';
const BACKEND_HTTP_URL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:10000';
const HOST_NAMES = ['Nithin', 'Maheshwaran', 'Raju', 'Sunil'];

export default function HostApp() {
  const [quizId, setQuizId] = useState('');
  const [hostName, setHostName] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [sessionInfo, setSessionInfo] = useState(null);
  const [hostToken, setHostToken] = useState('');
  const [started, setStarted] = useState(false);
  const [quizInProgress, setQuizInProgress] = useState(false);
  
  const [timer, setTimer] = useState(0);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [totalQuestions, setTotalQuestions] = useState(0);

  const [currentQuestionText, setCurrentQuestionText] = useState('');
  const [isCompletedState, setIsCompletedState] = useState(false);
  const [showResultsButton, setShowResultsButton] = useState(false);
  
  const [results, setResults] = useState(null);
  const [evaluating, setEvaluating] = useState(false);
  const wsRef = useRef(null);

  const connectToSession = (targetSessionId, targetHostToken) => new Promise((resolve, reject) => {
    const websocket = new WebSocket(`${BACKEND_WS_URL}/ws/${encodeURIComponent(targetSessionId)}`);
    let settled = false;
    const timeoutId = setTimeout(() => {
      if (!settled) {
        settled = true;
        websocket.close();
        reject(new Error("Timed out while connecting to the quiz room."));
      }
    }, 10000);

    const failConnection = (error) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeoutId);
        websocket.close();
        reject(error);
      }
    };

    websocket.onopen = () => {
      websocket.send(JSON.stringify({
        type: 'join_quiz',
        role: 'host',
        hostToken: targetHostToken
      }));
    };

    websocket.onerror = () => {
      failConnection(new Error("Failed to connect to backend WebSocket server."));
    };

    websocket.onclose = () => {
      failConnection(new Error("Host authorization failed or the quiz room is unavailable."));
    };

    websocket.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === 'error') {
          failConnection(new Error(data.message));
        } else if (data.type === 'host_session_state' && !settled) {
          settled = true;
          clearTimeout(timeoutId);
          wsRef.current = websocket;
          setSessionId(targetSessionId);
          setHostToken(targetHostToken);
          setSessionInfo(data.session);
          setHostName(data.session.hostName);
          setStarted(true);
          setQuizInProgress(data.isStarted);
          setCurrentQuestionText(data.question_text);
          setTimer(data.timer_seconds);
          setCurrentIndex(data.index);
          setTotalQuestions(data.total);
          setIsCompletedState(data.isCompleted);
          setShowResultsButton(data.showResultsButton);
          resolve();
        } else if (data.type === 'host_question_sync') {
          setQuizInProgress(true);
          setCurrentQuestionText(data.question_text);
          setTimer(data.timer_seconds);
          setCurrentIndex(data.index);
          setTotalQuestions(data.total);
          setIsCompletedState(false);
        } else if (data.type === 'host_quiz_completed_display') {
          setCurrentQuestionText('');
          setIsCompletedState(true);
        } else if (data.type === 'enable_results_button') {
          setShowResultsButton(true);
        }
      } catch (err) {
        console.error("Error parsing incoming WS message:", err);
        failConnection(new Error("Received an invalid response from the quiz server."));
      }
    };
  });

  const handleCreateQuiz = async (e) => {
    e.preventDefault();
    if (!quizId.trim()) {
      alert("Please enter a valid Quiz ID");
      return;
    }

    try {
      const response = await fetch(`${BACKEND_HTTP_URL}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quizId: quizId.trim(), hostName: hostName.trim() })
      });
      const session = await response.json();
      if (!response.ok) {
        throw new Error(session.detail || "Failed to create quiz session");
      }

      await connectToSession(session.sessionId, session.hostToken);
    } catch (err) {
      console.error("Error creating quiz session:", err);
      alert(err.message || "Server connection error while creating the quiz session.");
    }
  };

  useEffect(() => {
    let interval = null;
    if (timer > 0) {
      interval = setInterval(() => setTimer(prev => prev - 1), 1000);
    }
    return () => clearInterval(interval);
  }, [timer]);

  const startQuizSequence = () => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'start_quiz_sequence' }));
      setQuizInProgress(true);
    }
  };

  const fetchResults = async () => {
    setEvaluating(true);
    try {
      const res = await fetch(`${BACKEND_HTTP_URL}/api/evaluate-quiz`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Host-Token': hostToken
        },
        body: JSON.stringify({ sessionId })
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Failed to fetch results");
      }
      if (data.success) {
        setSessionInfo(data.session);
        setResults(data.results);
      } else {
        alert(data.error || "Failed to fetch results");
      }
    } catch (err) {
      console.error(err);
      alert(err.message || "Server connection error while fetching results.");
    } finally {
      setEvaluating(false);
    }
  };

  const exportToCSV = () => {
    if (!results || results.length === 0) {
      alert("No results available to export!");
      return;
    }

    let csvContent = "data:text/csv;charset=utf-8,";
    csvContent += "Host,USN,Username,Email,College,Semester,Phone,Score,Total,Percentage,Submission Date,Submission Time\n";

    results.forEach(res => {
      const row = [
        `"${res.student.hostName || sessionInfo?.hostName || ''}"`,
        `"${res.student.usn || ''}"`,
        `"${res.student.username || ''}"`,
        `"${res.student.email || ''}"`,
        `"${res.student.college || ''}"`,
        `"${res.student.semester || ''}"`,
        `"${res.student.phone || ''}"`,
        res.score,
        res.total,
        `${res.percentage}%`,
        res.submittedAt ? `"${new Date(res.submittedAt).toLocaleDateString()}"` : '""',
        res.submittedAt ? `"${new Date(res.submittedAt).toLocaleTimeString()}"` : '""'
      ];
      csvContent += row.join(",") + "\n";
    });

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `Quiz_Results_${sessionId}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  if (!started) {
    return (
      <main className="relative min-h-screen overflow-hidden px-4 py-8 text-white flex items-center justify-center">
        <div className="pointer-events-none absolute left-[10%] top-[15%] h-72 w-72 rounded-full bg-indigo-500/10 blur-3xl"></div>
        <div className="pointer-events-none absolute bottom-[10%] right-[10%] h-72 w-72 rounded-full bg-violet-500/10 blur-3xl"></div>
        <section className="relative w-full max-w-md overflow-hidden rounded-[2rem] border border-slate-700/80 bg-slate-900/85 p-8 shadow-[0_30px_100px_-35px_rgba(0,0,0,0.9)] backdrop-blur-xl">
          <div className="mb-8 text-center">
            <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-400 to-violet-500 text-xl font-black text-white shadow-lg shadow-indigo-500/20">M</div>
            <p className="text-xs font-bold uppercase tracking-[0.35em] text-indigo-400">Host control</p>
            <h1 className="mt-2 text-3xl font-black">MTD Marathon</h1>
            <p className="mt-2 text-sm text-slate-400">Create a live quiz room</p>
          </div>
          <form onSubmit={handleCreateQuiz} className="space-y-4">
            <div>
              <label className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-400">Host name</label>
              <select
                value={hostName}
                onChange={e => setHostName(e.target.value)}
                required
                className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-4 py-3.5 text-sm text-white outline-none transition focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10"
              >
                <option value="" disabled>Select host name</option>
                {HOST_NAMES.map(name => <option key={name} value={name}>{name}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-400">Quiz ID</label>
              <input
                type="text"
                placeholder="Enter Quiz ID"
                value={quizId}
                onChange={e => setQuizId(e.target.value)}
                required
                className="w-full rounded-xl border border-slate-700 bg-slate-950/70 px-4 py-3.5 text-sm uppercase tracking-wider text-white outline-none transition placeholder:text-slate-600 placeholder:normal-case placeholder:tracking-normal focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10"
              />
            </div>
            <button type="submit" className="mt-2 w-full cursor-pointer rounded-xl bg-gradient-to-r from-indigo-500 to-violet-500 px-5 py-4 font-bold text-white shadow-lg shadow-indigo-500/20 transition hover:-translate-y-0.5 hover:brightness-110 active:translate-y-0">
              Create quiz room
            </button>
          </form>
        </section>
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-[radial-gradient(circle_at_top,rgba(99,102,241,0.12),transparent_30rem)] text-white flex flex-col">
      <nav className="sticky top-0 z-20 border-b border-slate-700/70 bg-slate-950/80 px-4 py-3 backdrop-blur-xl sm:px-8">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
          <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 sm:px-4">
            <span className="hidden text-xs font-bold uppercase tracking-wider text-indigo-300 sm:inline">Question </span>
            <span className="text-sm font-mono font-bold text-white">{totalQuestions > 0 ? `${currentIndex + 1} / ${totalQuestions}` : '0 / 0'}</span>
          </div>
          <div className="text-center">
            <p className="text-[10px] font-bold uppercase tracking-[0.28em] text-indigo-400">Host console</p>
            <h1 className="text-base font-black tracking-[0.12em] text-white sm:text-xl">MTD MARATHON</h1>
          </div>
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 sm:px-4">
            <span className="hidden text-xs font-bold uppercase tracking-wider text-rose-300 sm:inline">Timer</span>
            <span className="font-mono text-base font-bold text-rose-200 sm:text-lg">{timer}s</span>
          </div>
        </div>
      </nav>

      <main className="flex-1 flex items-center justify-center p-8">
        <div className="max-w-4xl w-full text-center space-y-8">
          {!currentQuestionText && !isCompletedState && (
            <div className="space-y-4">
              {quizInProgress ? (
                <>
                  <h2 className="text-3xl font-bold text-gray-200">Quiz in progress</h2>
                  <p className="text-gray-400">Waiting for the current question to finish.</p>
                </>
              ) : (
                <>
                  <h2 className="text-3xl font-bold text-gray-200">Room Ready: {sessionId}</h2>
                  {sessionInfo && <p className="text-sm text-gray-400">{sessionInfo.quizId} · {sessionInfo.hostName} · {new Date(sessionInfo.createdAt).toLocaleString()}</p>}
                  <p className="text-gray-400">Share the session ID with students to join.</p>
                  <button
                    type="button"
                    onClick={startQuizSequence}
                    className="bg-indigo-600 text-white px-10 py-4 rounded-xl text-xl font-bold hover:bg-indigo-500 shadow-xl transition transform hover:scale-105 cursor-pointer"
                  >
                    Start Quiz Now
                  </button>
                </>
              )}
              <div className="mt-6 rounded-xl border border-gray-700 bg-gray-800 p-4 text-left">
                <p className="text-sm font-bold text-indigo-300">Co-host access</p>
                <p className="mt-1 text-xs text-gray-400">Share this token only with trusted co-hosts. It grants control of this quiz session and access to results.</p>
                <p className="mt-2 break-all font-mono text-sm text-white">{hostToken}</p>
              </div>
            </div>
          )}

          {currentQuestionText && (
            <div className="bg-gray-800/80 backdrop-blur border border-gray-700 p-12 rounded-3xl shadow-2xl">
              <span className="text-indigo-400 font-bold tracking-wider uppercase text-sm">Active Question</span>
              <h2 className="text-4xl font-extrabold mt-4 mb-6 text-white leading-relaxed">
                {currentQuestionText}
              </h2>
            </div>
          )}

          {isCompletedState && !showResultsButton && (
            <div className="bg-emerald-950/40 border border-emerald-500/50 p-10 rounded-3xl shadow-xl animate-pulse">
              <h2 className="text-4xl font-bold text-emerald-400 mb-2">Quiz Completed!</h2>
              <p className="text-gray-300 text-lg">Finalizing submissions...</p>
            </div>
          )}

          {showResultsButton && (
            <div className="space-y-6">
              <div className="bg-emerald-950/60 border border-emerald-500 p-6 rounded-2xl">
                <h2 className="text-2xl font-bold text-emerald-400 mb-2">Quiz Session Concluded</h2>
                <button 
                  type="button"
                  onClick={fetchResults}
                  disabled={evaluating}
                  className="mt-4 bg-emerald-600 text-white px-8 py-4 rounded-xl text-lg font-bold hover:bg-emerald-500 shadow-lg transition cursor-pointer"
                >
                  {evaluating ? "Evaluating Scores..." : "Display Results"}
                </button>
              </div>
            </div>
          )}

          {results && (
            <div className="mt-8 bg-gray-800 border border-gray-700 rounded-2xl p-6 shadow-xl text-left">
              <div className="flex justify-between items-center mb-4">
                <h3 className="text-xl font-bold text-indigo-300">Final Student Scoreboard</h3>
                <button 
                  type="button"
                  onClick={exportToCSV}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 rounded-lg text-sm font-bold shadow transition cursor-pointer"
                >
                  📥 Download Excel (CSV)
                </button>
              </div>
              {sessionInfo && (
                <p className="mb-4 text-sm text-gray-400">
                  Quiz {sessionInfo.quizId} · Session {sessionInfo.sessionId} · Host {sessionInfo.hostName}
                  {sessionInfo.createdAt && ` · Created ${new Date(sessionInfo.createdAt).toLocaleString()}`}
                </p>
              )}
              <div className="overflow-x-auto max-h-96 overflow-y-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="bg-gray-900 border-b border-gray-700 text-gray-400">
                      <th className="p-3">Host</th>
                      <th className="p-3">Name / USN</th>
                      <th className="p-3">College & Sem</th>
                      <th className="p-3">Contact Info</th>
                      <th className="p-3">Score</th>
                      <th className="p-3">Percentage</th>
                      <th className="p-3">Submission Date</th>
                      <th className="p-3">Submission Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {results.map((res, i) => (
                      <tr key={i} className="border-b border-gray-700/50 hover:bg-gray-900/40">
                        <td className="p-3 text-gray-300">{res.student.hostName || sessionInfo?.hostName}</td>
                        <td className="p-3">
                          <div className="font-bold text-white">{res.student.username}</div>
                          <div className="text-xs text-gray-400">{res.student.usn}</div>
                        </td>
                        <td className="p-3">
                          <div className="text-gray-200">{res.student.college}</div>
                          <div className="text-xs text-gray-400">Sem: {res.student.semester}</div>
                        </td>
                        <td className="p-3">
                          <div className="text-gray-300 text-xs">{res.student.email}</div>
                          <div className="text-gray-400 text-xs">{res.student.phone}</div>
                        </td>
                        <td className="p-3 font-semibold text-indigo-400">{res.score} / {res.total}</td>
                        <td className="p-3 font-bold text-emerald-400">{res.percentage}%</td>
                        <td className="p-3 text-gray-300">
                          {res.submittedAt ? new Date(res.submittedAt).toLocaleDateString() : 'Not submitted'}
                        </td>
                        <td className="p-3 text-gray-300">
                          {res.submittedAt ? new Date(res.submittedAt).toLocaleTimeString() : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}