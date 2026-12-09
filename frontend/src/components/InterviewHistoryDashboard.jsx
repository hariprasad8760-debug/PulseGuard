import React, { useState, useEffect, useCallback } from 'react';
import {
  History,
  Video,
  Clock,
  CheckCircle2,
  Activity,
  RefreshCw,
  Calendar,
  KeyRound,
  UserCheck,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  Loader2
} from 'lucide-react';
import { fetchInterviewHistory, fetchInterviewDetail, fetchMyRooms } from '../services/api';

function formatDateTime(isoString) {
  if (!isoString) return '—';
  try {
    const dt = new Date(isoString);
    return dt.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return isoString;
  }
}

export default function InterviewHistoryDashboard({
  currentUser = null,
  refreshTrigger = 0,
  onSessionExpired
}) {
  const [historySummary, setHistorySummary] = useState({
    total_interviews: 0,
    completed_interviews: 0,
    active_interviews: 0,
    interviews: []
  });
  const [roomsCount, setRoomsCount] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [expandedId, setExpandedId] = useState(null);
  const [detailMap, setDetailMap] = useState({});
  const [loadingDetailId, setLoadingDetailId] = useState(null);

  const loadDashboardData = useCallback(async () => {
    if (!currentUser?.token) return;
    setIsLoading(true);
    setErrorMessage('');

    const [histRes, roomsRes] = await Promise.all([
      fetchInterviewHistory(),
      fetchMyRooms()
    ]);

    setIsLoading(false);

    if (histRes?.unauthorized || roomsRes?.unauthorized) {
      if (onSessionExpired) onSessionExpired(Boolean(histRes?.expired || roomsRes?.expired));
      return;
    }

    if (histRes?.success && histRes.data) {
      setHistorySummary({
        total_interviews: histRes.data.total_interviews || 0,
        completed_interviews: histRes.data.completed_interviews || 0,
        active_interviews: histRes.data.active_interviews || 0,
        interviews: Array.isArray(histRes.data.interviews) ? histRes.data.interviews : []
      });
    } else {
      setErrorMessage(histRes?.error || 'Unable to load interview history.');
    }

    if (roomsRes?.success && roomsRes.data) {
      setRoomsCount(roomsRes.data.total || 0);
    }
  }, [currentUser?.token, onSessionExpired]);

  useEffect(() => {
    loadDashboardData();
  }, [loadDashboardData, refreshTrigger]);

  const handleToggleDetail = async (interviewId) => {
    if (expandedId === interviewId) {
      setExpandedId(null);
      return;
    }
    setExpandedId(interviewId);
    if (!detailMap[interviewId]) {
      setLoadingDetailId(interviewId);
      const res = await fetchInterviewDetail(interviewId);
      setLoadingDetailId(null);
      if (res?.unauthorized) {
        if (onSessionExpired) onSessionExpired(Boolean(res.expired));
        return;
      }
      if (res?.success && res.data) {
        setDetailMap((prev) => ({ ...prev, [interviewId]: res.data }));
      }
    }
  };

  if (!currentUser?.token) return null;

  return (
    <section
      id="interview-dashboard"
      className="bg-slate-50/70 dark:bg-slate-900/50 py-14 border-b border-slate-100 dark:border-slate-800 transition-colors duration-200"
    >
      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
        {/* Section Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-center space-x-3">
            <div className="w-11 h-11 rounded-xl bg-deepsea-900 dark:bg-deepsea-800 flex items-center justify-center shadow-md">
              <History className="w-5 h-5 text-sky-400" />
            </div>
            <div>
              <h2 className="text-2xl font-bold text-deepsea-900 dark:text-white">Interview History</h2>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                MySQL-backed record of your hosted and joined secure sessions
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={loadDashboardData}
            disabled={isLoading}
            className="inline-flex items-center justify-center space-x-2 px-4 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-deepsea-800 dark:text-sky-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors shadow-xs cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh History</span>
          </button>
        </div>

        {/* Summary Metrics */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-xs">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Total Interviews</span>
              <History className="w-4 h-4 text-deepsea-700 dark:text-sky-400" />
            </div>
            <p className="text-2xl font-extrabold text-deepsea-900 dark:text-white" data-testid="total-interviews-count">
              {historySummary.total_interviews}
            </p>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-xs">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Completed</span>
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            </div>
            <p className="text-2xl font-extrabold text-emerald-700 dark:text-emerald-400">
              {historySummary.completed_interviews}
            </p>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-xs">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Active Sessions</span>
              <Activity className="w-4 h-4 text-sky-500" />
            </div>
            <p className="text-2xl font-extrabold text-sky-600 dark:text-sky-400">
              {historySummary.active_interviews}
            </p>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-xs">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">My Rooms</span>
              <Video className="w-4 h-4 text-deepsea-700 dark:text-sky-400" />
            </div>
            <p className="text-2xl font-extrabold text-deepsea-900 dark:text-white">
              {roomsCount}
            </p>
          </div>
        </div>

        {/* Error banner */}
        {errorMessage && (
          <div className="bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-900 rounded-2xl p-4 flex items-center space-x-3">
            <AlertCircle className="w-5 h-5 text-rose-500 shrink-0" />
            <span className="text-xs sm:text-sm text-rose-700 dark:text-rose-300 font-medium">{errorMessage}</span>
          </div>
        )}

        {/* Recent Interviews Table/List */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-card overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-bold text-deepsea-900 dark:text-white uppercase tracking-wider">
              Recent Interviews
            </h3>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Latest first • Account: {currentUser.email}
            </span>
          </div>

          {isLoading && historySummary.interviews.length === 0 ? (
            <div className="py-12 flex items-center justify-center space-x-2 text-sm text-slate-500 dark:text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-sky-500" />
              <span>Loading interview records from MySQL...</span>
            </div>
          ) : historySummary.interviews.length === 0 ? (
            <div className="py-12 px-6 text-center space-y-2">
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">No interviews recorded yet</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Create or join a secure interview room above to start logging your sessions.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {historySummary.interviews.map((item) => {
                const isExpanded = expandedId === item.interview_id;
                const detailed = detailMap[item.interview_id] || item;
                const isCompleted = item.interview_status === 'completed';

                return (
                  <div key={item.interview_id} className="p-5 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors">
                    <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-3">
                        <div className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-lg bg-deepsea-50 dark:bg-slate-800 border border-deepsea-200/70 dark:border-slate-700">
                          <KeyRound className="w-3.5 h-3.5 text-deepsea-700 dark:text-sky-400" />
                          <span className="font-mono text-xs font-extrabold text-deepsea-900 dark:text-white tracking-wider">
                            {item.room_code}
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400">
                            (Room #{item.room_id})
                          </span>
                        </div>

                        <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider border ${
                          isCompleted
                            ? 'bg-emerald-50 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900'
                            : 'bg-sky-50 dark:bg-sky-950/70 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-900'
                        }`}>
                          {item.interview_status}
                        </span>

                        <span className="inline-flex items-center space-x-1 text-xs text-slate-600 dark:text-slate-300 font-medium">
                          <UserCheck className="w-3.5 h-3.5 text-slate-400" />
                          <span>{item.user_role_in_interview}</span>
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-300">
                        <span className="inline-flex items-center space-x-1.5">
                          <Calendar className="w-3.5 h-3.5 text-slate-400" />
                          <span>{formatDateTime(item.interview_date)}</span>
                        </span>
                        <span className="inline-flex items-center space-x-1.5 font-semibold">
                          <Clock className="w-3.5 h-3.5 text-slate-400" />
                          <span>{item.duration_formatted}</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => handleToggleDetail(item.interview_id)}
                          className="inline-flex items-center space-x-1 text-deepsea-700 dark:text-sky-400 hover:underline font-semibold cursor-pointer"
                        >
                          <span>Details</span>
                          {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                        {loadingDetailId === item.interview_id ? (
                          <div className="col-span-full flex items-center space-x-2 text-slate-500">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Fetching record #{item.interview_id}...</span>
                          </div>
                        ) : (
                          <>
                            <div className="bg-slate-50 dark:bg-slate-800/70 rounded-xl p-3">
                              <p className="text-[10px] uppercase font-bold text-slate-400 mb-0.5">Interview ID</p>
                              <p className="font-mono font-bold text-slate-800 dark:text-white">#{detailed.interview_id}</p>
                            </div>
                            <div className="bg-slate-50 dark:bg-slate-800/70 rounded-xl p-3">
                              <p className="text-[10px] uppercase font-bold text-slate-400 mb-0.5">Interviewer / Host</p>
                              <p className="font-semibold text-slate-800 dark:text-white">{detailed.interviewer_name}</p>
                            </div>
                            <div className="bg-slate-50 dark:bg-slate-800/70 rounded-xl p-3">
                              <p className="text-[10px] uppercase font-bold text-slate-400 mb-0.5">Participant</p>
                              <p className="font-semibold text-slate-800 dark:text-white">
                                {detailed.participant_name || 'No external participant joined'}
                              </p>
                            </div>
                            <div className="bg-slate-50 dark:bg-slate-800/70 rounded-xl p-3">
                              <p className="text-[10px] uppercase font-bold text-slate-400 mb-0.5">Session Window</p>
                              <p className="font-medium text-slate-700 dark:text-slate-200">
                                {formatDateTime(detailed.start_time)} → {detailed.end_time ? formatDateTime(detailed.end_time) : 'Active'}
                              </p>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
