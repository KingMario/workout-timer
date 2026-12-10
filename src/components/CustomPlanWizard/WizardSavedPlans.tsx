import React, { useState } from 'react';
import { BUILT_IN_PLANS } from '../../schemas';
import { WorkoutPlan } from '../../schemas/workout-plan';
import type { SavedPlan } from '../../utils/storage';

interface WizardSavedPlansProps {
  savedPlans: SavedPlan[];
  activePlanId?: string;
  onLoadPlan: (plan: SavedPlan) => void;
  onLoadBuiltInPlan: (planMap: { data: WorkoutPlan; id: string }) => void;
  onDeletePlan: (id: string) => void;
  onRenamePlan: (id: string, newTitle: string) => void;
  onCopyPlan: (plan: SavedPlan) => void;
  onClose: () => void;
}

export default function WizardSavedPlans({
  savedPlans,
  activePlanId,
  onLoadPlan,
  onLoadBuiltInPlan,
  onDeletePlan,
  onRenamePlan,
  onCopyPlan,
  onClose,
}: WizardSavedPlansProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');

  const startEditing = (plan: SavedPlan) => {
    setEditingId(plan.id);
    setEditTitle(plan.title);
  };

  const cancelEditing = () => {
    setEditingId(null);
    setEditTitle('');
  };

  const submitRename = (id: string) => {
    const trimmed = editTitle.trim();
    if (trimmed && trimmed !== savedPlans.find((p) => p.id === id)?.title) {
      onRenamePlan(id, trimmed);
    }
    setEditingId(null);
  };

  return (
    <div className="space-y-6">
      {/* Built-in Plans */}
      <div className="space-y-3">
        <h3 className="text-sm font-bold text-gray-400 dark:text-zinc-300 uppercase tracking-wider">
          📋 系统内置计划
        </h3>
        {BUILT_IN_PLANS.map((plan) => {
          const isActive =
            (!activePlanId && plan.id === 'default-workout') ||
            activePlanId === plan.id;
          return (
            <div
              key={plan.id}
              className={`flex justify-between items-center p-4 rounded-lg border transition-all ${
                isActive
                  ? 'bg-green-50 dark:bg-green-900/20 border-green-300 dark:border-green-800 ring-1 ring-green-200 dark:ring-green-900/50 shadow-sm'
                  : 'bg-gray-50 dark:bg-zinc-800/50 border-gray-100 dark:border-zinc-800 hover:border-blue-200 dark:hover:border-blue-900'
              }`}
            >
              <div className="flex-1">
                <div className="flex items-center gap-2">
                  <div className="font-bold text-gray-800 dark:text-gray-200">
                    {plan.title}
                  </div>
                  {isActive && (
                    <span className="text-[10px] bg-green-700 text-white px-1.5 py-0.5 rounded uppercase font-bold tracking-wider">
                      当前使用
                    </span>
                  )}
                </div>
                <div className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  {plan.description}
                </div>
              </div>
              <div className="ml-2 sm:ml-4 shrink-0">
                <button
                  onClick={() => {
                    onLoadBuiltInPlan({ data: plan.data, id: plan.id });
                    onClose();
                  }}
                  disabled={isActive}
                  aria-label={isActive ? '已载入' : '载入'}
                  className={`p-1.5 sm:px-4 sm:py-1.5 text-sm rounded transition-colors font-medium flex items-center gap-1.5 ${
                    isActive
                      ? 'bg-gray-200 dark:bg-zinc-700 text-gray-400 dark:text-zinc-500 cursor-not-allowed'
                      : 'bg-blue-600 text-white hover:bg-blue-700'
                  }`}
                  title={isActive ? '已载入' : '载入'}
                >
                  <svg
                    className="w-4 h-4 sm:hidden"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M5 13l4 4L19 7"
                    />
                  </svg>
                  <span className="hidden sm:inline">
                    {isActive ? '已载入' : '载入'}
                  </span>
                  {!isActive && <span className="sm:hidden">载入</span>}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Saved Plans */}
      <div className="space-y-3 pt-4 border-t border-gray-100 dark:border-zinc-800">
        <h3 className="text-sm font-bold text-gray-400 dark:text-zinc-300 uppercase tracking-wider">
          💾 我的收藏
        </h3>
        {savedPlans.length === 0 ? (
          <div className="text-center py-6 text-gray-500 dark:text-gray-400 text-sm italic">
            暂无收藏的计划
          </div>
        ) : (
          <div className="space-y-3">
            {savedPlans.map((plan) => {
              const isActive = plan.id === activePlanId;
              const isEditing = editingId === plan.id;

              return (
                <div
                  key={plan.id}
                  className={`flex justify-between items-center p-4 rounded-lg border transition-all ${
                    isActive
                      ? 'bg-blue-50 dark:bg-blue-900/20 border-blue-300 dark:border-blue-800 ring-1 ring-blue-200 dark:ring-blue-900/50 shadow-sm'
                      : 'bg-gray-50 dark:bg-zinc-800/50 border-gray-100 dark:border-zinc-800 hover:border-blue-200 dark:hover:border-blue-900'
                  }`}
                >
                  <div className="flex-1 mr-4">
                    {isEditing ? (
                      <div className="flex items-center gap-2">
                        <input
                          autoFocus
                          type="text"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key !== 'Enter' && e.key !== 'Escape') {
                              return;
                            }
                            // Safari can report the IME confirmation key after compositionend.
                            if (
                              e.nativeEvent.isComposing ||
                              e.nativeEvent.keyCode === 229
                            ) {
                              e.stopPropagation();
                              return;
                            }
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              submitRename(plan.id);
                            } else {
                              cancelEditing();
                            }
                          }}
                          onBlur={() => submitRename(plan.id)}
                          className="flex-1 px-2 py-1 text-sm border rounded bg-white dark:bg-zinc-800 border-blue-400 dark:border-blue-600 outline-none focus:ring-2 focus:ring-blue-500/20"
                        />
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-2 group">
                          <div className="font-bold text-gray-800 dark:text-gray-200">
                            {plan.title}
                          </div>
                          <button
                            onClick={() => startEditing(plan)}
                            className="p-1 text-gray-400 hover:text-blue-500 opacity-0 group-hover:opacity-100 transition-all focus:opacity-100"
                            title="重命名"
                          >
                            <svg
                              className="w-3.5 h-3.5"
                              fill="none"
                              stroke="currentColor"
                              viewBox="0 0 24 24"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"
                              />
                            </svg>
                          </button>
                          {isActive && (
                            <span className="text-[10px] bg-blue-600 text-white px-1.5 py-0.5 rounded uppercase font-bold tracking-wider">
                              当前使用
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                          {new Date(plan.createdAt).toLocaleDateString()} ·{' '}
                          {plan.data.length} 个阶段
                        </div>
                      </>
                    )}
                  </div>
                  <div className="flex gap-1.5 sm:gap-2 shrink-0">
                    {!isEditing && (
                      <>
                        <button
                          onClick={() => onCopyPlan(plan)}
                          className="p-1.5 sm:px-3 sm:py-1.5 bg-gray-100 dark:bg-zinc-800 text-gray-600 dark:text-gray-300 text-sm rounded hover:bg-gray-200 dark:hover:bg-zinc-700 transition-colors group flex items-center gap-1.5"
                          title="复制 JSON"
                        >
                          <svg
                            className="w-4 h-4 sm:w-3.5 sm:h-3.5"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth={2}
                              d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3"
                            />
                          </svg>
                          <span className="hidden sm:inline">JSON</span>
                        </button>
                        <button
                          onClick={() => {
                            onLoadPlan(plan);
                            onClose();
                          }}
                          disabled={isActive}
                          aria-label={isActive ? '已载入' : '载入'}
                          className={`p-1.5 sm:px-3 sm:py-1.5 text-sm rounded transition-colors font-medium flex items-center gap-1.5 ${
                            isActive
                              ? 'bg-gray-200 dark:bg-zinc-700 text-gray-400 dark:text-zinc-500 cursor-not-allowed'
                              : 'bg-blue-600 text-white hover:bg-blue-700'
                          }`}
                          title={isActive ? '已载入' : '载入'}
                        >
                          <svg
                            className="w-4 h-4 sm:hidden"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth={2}
                              d="M5 13l4 4L19 7"
                            />
                          </svg>
                          <span className="hidden sm:inline">
                            {isActive ? '已载入' : '载入'}
                          </span>
                          {!isActive && <span className="sm:hidden">载入</span>}
                        </button>
                        <button
                          onClick={() => onDeletePlan(plan.id)}
                          aria-label="删除"
                          className="p-1.5 sm:px-3 sm:py-1.5 bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 text-sm rounded hover:bg-red-100 dark:hover:bg-red-900/40 transition-colors flex items-center gap-1.5"
                          title="删除"
                        >
                          <svg
                            className="w-4 h-4 sm:hidden"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth={2}
                              d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                            />
                          </svg>
                          <span className="hidden sm:inline">删除</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
