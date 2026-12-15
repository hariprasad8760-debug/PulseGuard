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
  Loader2,
  Trash2,
  X
} from 'lucide-react';
import {
  fetchInterviewHistory,
  fetchInterviewDetail,
  fetchMyRooms,
  deleteInterviewHistory,
  bulkDeleteInterviewHistory
} from '../services/api';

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
  const [deleteConfirmItem, setDeleteConfirmItem] = useState(null);
  const [bulkDeleteConfirmOpen, setBulkDeleteConfirmOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [deletingId, setDeletingId] = useState(null);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);
  const [actionFeedback, setActionFeedback] = useState(null);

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
      const nextRows = Array.isArray(histRes.data.interviews) ? histRes.data.interviews : [];
      setHistorySummary({
        total_interviews: histRes.data.total_interviews || 0,
        completed_interviews: histRes.data.completed_interviews || 0,
        active_interviews: histRes.data.active_interviews || 0,
        interviews: nextRows
      });
      const validIds = new Set(nextRows.map((r) => r.interview_id));
      setSelectedIds((prev) => prev.filter((id) => validIds.has(id)));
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

  const handleConfirmDelete = async () => {
    if (!deleteConfirmItem || deletingId !== null) return;
    const target = deleteConfirmItem;
    setDeletingId(target.interview_id);
    setActionFeedback(null);

    const res = await deleteInterviewHistory(target.interview_id);
    setDeletingId(null);

    if (res?.unauthorized) {
      setDeleteConfirmItem(null);
      if (onSessionExpired) onSessionExpired(Boolean(res.expired));
      return;
    }

    if (res?.success) {
      setDeleteConfirmItem(null);
      setSelectedIds((prev) => prev.filter((id) => id !== target.interview_id));
      setHistorySummary((prev) => {
        const remaining = prev.interviews.filter((row) => row.interview_id !== target.interview_id);
        return {
          total_interviews: remaining.length,
          completed_interviews: remaining.filter((row) => row.interview_status === 'completed').length,
          active_interviews: remaining.filter((row) => row.interview_status === 'active').length,
          interviews: remaining
        };
      });
      setDetailMap((prev) => {
        const copy = { ...prev };
        delete copy[target.interview_id];
        return copy;
      });
      if (expandedId === target.interview_id) {
        setExpandedId(null);
      }
      setActionFeedback({
        type: 'success',
        message: `Interview history record for room ${target.room_code} permanently deleted.`
      });
      setTimeout(() => {
        setActionFeedback((curr) => (curr?.type === 'success' ? null : curr));
      }, 4500);
    } else {
      setDeleteConfirmItem(null);
      setActionFeedback({
        type: 'error',
        message: res?.error || 'Failed to delete interview history record.'
      });
    }
  };

  const deletableRows = historySummary.interviews.filter(
    (item) => item.interviewer_id === currentUser?.id || item.user_role_in_interview === 'Interviewer'
  );
  const deletableIds = deletableRows.map((item) => item.interview_id);
  const allDeletableSelected =
    deletableIds.length > 0 && deletableIds.every((id) => selectedIds.includes(id));

  const handleToggleSelectRow = (interviewId) => {
    setSelectedIds((prev) =>
      prev.includes(interviewId) ? prev.filter((id) => id !== interviewId) : [...prev, interviewId]
    );
  };

  const handleToggleSelectAll = () => {
    if (allDeletableSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(deletableIds);
    }
  };

  const handleConfirmBulkDelete = async () => {
    if (selectedIds.length === 0 || isBulkDeleting) return;
    const idsToDelete = [...selectedIds];
    setIsBulkDeleting(true);
    setActionFeedback(null);

    const res = await bulkDeleteInterviewHistory(idsToDelete);
    setIsBulkDeleting(false);

    if (res?.unauthorized) {
      setBulkDeleteConfirmOpen(false);
      if (onSessionExpired) onSessionExpired(Boolean(res.expired));
      return;
    }

    if (res?.success) {
      const removedIds = Array.isArray(res.data?.deleted_ids) ? res.data.deleted_ids : idsToDelete;
      const removedSet = new Set(removedIds);
      setBulkDeleteConfirmOpen(false);
      setSelectedIds([]);
      setHistorySummary((prev) => {
        const remaining = prev.interviews.filter((row) => !removedSet.has(row.interview_id));
        return {
          total_interviews: remaining.length,
          completed_interviews: remaining.filter((row) => row.interview_status === 'completed').length,
          active_interviews: remaining.filter((row) => row.interview_status === 'active').length,
          interviews: remaining
        };
      });
      setDetailMap((prev) => {
        const copy = { ...prev };
        removedIds.forEach((id) => delete copy[id]);
        return copy;
      });
      if (expandedId !== null && removedSet.has(expandedId)) {
        setExpandedId(null);
      }
      setActionFeedback({
        type: 'success',
        message: `${removedIds.length} selected interview history record(s) permanently deleted.`
      });
      setTimeout(() => {
        setActionFeedback((curr) => (curr?.type === 'success' ? null : curr));
      }, 4500);
    } else {
      setBulkDeleteConfirmOpen(false);
      setActionFeedback({
        type: 'error',
        message: res?.error || 'Failed to delete selected interview history records.'
      });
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

        {/* Action Feedback Banner (Delete success or failure) */}
        {actionFeedback && (
          <div
            role="status"
            className={`rounded-2xl p-4 border flex items-center justify-between space-x-3 ${
              actionFeedback.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
                : 'bg-rose-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300'
            }`}
          >
            <div className="flex items-center space-x-2.5 text-xs sm:text-sm font-semibold">
              {actionFeedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{actionFeedback.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionFeedback(null)}
              className="opacity-70 hover:opacity-100 cursor-pointer"
              aria-label="Dismiss notification"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Error banner */}
        {errorMessage && (
          <div className="bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-900 rounded-2xl p-4 flex items-center space-x-3">
            <AlertCircle className="w-5 h-5 text-rose-500 shrink-0" />
            <span className="text-xs sm:text-sm text-rose-700 dark:text-rose-300 font-medium">{errorMessage}</span>
          </div>
        )}

        {/* Recent Interviews Table/List */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-card overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-deepsea-900 dark:text-white uppercase tracking-wider">
                Recent Interviews
              </h3>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Latest first • Account: {currentUser.email}
              </span>
            </div>

            {deletableRows.length > 0 && (
              <div className="flex items-center space-x-3">
                <label className="inline-flex items-center space-x-2 px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={allDeletableSelected}
                    onChange={handleToggleSelectAll}
                    className="w-3.5 h-3.5 rounded accent-deepsea-800 dark:accent-sky-400 cursor-pointer"
                    aria-label="Select all interview history"
                  />
                  <span>Select All ({deletableRows.length})</span>
                </label>

                {selectedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setBulkDeleteConfirmOpen(true)}
                    disabled={isBulkDeleting}
                    className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                    aria-label="Delete selected interviews"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Selected ({selectedIds.length})</span>
                  </button>
                )}
              </div>
            )}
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
                const canDeleteRow =
                  item.interviewer_id === currentUser.id || item.user_role_in_interview === 'Interviewer';
                const isRowSelected = selectedIds.includes(item.interview_id);

                return (
                  <div key={item.interview_id} className="p-5 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors">
                    <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-3">
                        {canDeleteRow && (
                          <input
                            type="checkbox"
                            checked={isRowSelected}
                            onChange={() => handleToggleSelectRow(item.interview_id)}
                            aria-label={`Select interview ${item.room_code}`}
                            className="w-4 h-4 rounded accent-deepsea-800 dark:accent-sky-400 cursor-pointer shrink-0"
                          />
                        )}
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
                        {(item.interviewer_id === currentUser.id || item.user_role_in_interview === 'Interviewer') && (
                          <button
                            type="button"
                            onClick={() => setDeleteConfirmItem(item)}
                            className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/60 border border-transparent hover:border-rose-200 dark:hover:border-rose-900 font-semibold transition-colors cursor-pointer"
                            title="Delete interview history record"
                            aria-label={`Delete interview ${item.room_code}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Delete</span>
                          </button>
                        )}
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

      {/* Delete Confirmation Popup Modal */}
      {deleteConfirmItem && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-history-title"
          onClick={() => deletingId === null && setDeleteConfirmItem(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-slate-900 border border-slate-700/80 shadow-2xl p-6 text-white space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between">
              <div className="w-11 h-11 rounded-xl bg-rose-500/15 border border-rose-500/40 flex items-center justify-center text-rose-400">
                <Trash2 className="w-5 h-5" />
              </div>
              <button
                type="button"
                disabled={deletingId !== null}
                onClick={() => setDeleteConfirmItem(null)}
                className="text-slate-400 hover:text-white p-1 rounded-lg cursor-pointer"
                aria-label="Close confirmation"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <h3 id="delete-history-title" className="text-lg font-extrabold text-white">
                Delete Interview History
              </h3>
              <p className="text-sm text-slate-300 leading-relaxed">
                Are you sure you want to delete this interview history?
              </p>
              <div className="mt-2 inline-flex items-center space-x-2 px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-300 font-mono">
                <span>Room {deleteConfirmItem.room_code}</span>
                <span>•</span>
                <span>{formatDateTime(deleteConfirmItem.interview_date)}</span>
              </div>
            </div>

            <div className="flex items-center justify-end space-x-3 pt-2">
              <button
                type="button"
                disabled={deletingId !== null}
                onClick={() => setDeleteConfirmItem(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs sm:text-sm font-semibold text-slate-200 transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingId !== null}
                onClick={handleConfirmDelete}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs sm:text-sm font-bold text-white inline-flex items-center space-x-1.5 shadow-lg shadow-rose-600/25 transition-colors cursor-pointer disabled:opacity-50"
              >
                {deletingId !== null ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Deleting...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Bulk Delete Selected Confirmation Popup Modal */}
      {bulkDeleteConfirmOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bulk-delete-history-title"
          onClick={() => !isBulkDeleting && setBulkDeleteConfirmOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-slate-900 border border-slate-700/80 shadow-2xl p-6 text-white space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between">
              <div className="w-11 h-11 rounded-xl bg-rose-500/15 border border-rose-500/40 flex items-center justify-center text-rose-400">
                <Trash2 className="w-5 h-5" />
              </div>
              <button
                type="button"
                disabled={isBulkDeleting}
                onClick={() => setBulkDeleteConfirmOpen(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg cursor-pointer"
                aria-label="Close bulk delete confirmation"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <h3 id="bulk-delete-history-title" className="text-lg font-extrabold text-white">
                Delete Selected Interview History
              </h3>
              <p className="text-sm text-slate-300 leading-relaxed">
                Are you sure you want to permanently delete {selectedIds.length} selected interview history record(s)?
              </p>
            </div>

            <div className="flex items-center justify-end space-x-3 pt-2">
              <button
                type="button"
                disabled={isBulkDeleting}
                onClick={() => setBulkDeleteConfirmOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs sm:text-sm font-semibold text-slate-200 transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isBulkDeleting}
                onClick={handleConfirmBulkDelete}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs sm:text-sm font-bold text-white inline-flex items-center space-x-1.5 shadow-lg shadow-rose-600/25 transition-colors cursor-pointer disabled:opacity-50"
              >
                {isBulkDeleting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Deleting...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete All Selected</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
