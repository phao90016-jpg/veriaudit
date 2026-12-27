import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "./api";
import { ROLE_ORDER, ROLE_LABELS, type Health, type RoleId, type State, type Task, type Verification } from "./types";

export type ToastTone = "info" | "success" | "warning" | "error";
export type Toast = { id: number; tone: ToastTone; title: string; detail?: string };

type AppContextValue = {
  health: Health | null;
  role: RoleId;
  setRole: (role: RoleId) => void;
  tasks: Task[];
  currentTask: Task | null;
  currentTaskId: string;
  selectTask: (id: string) => void;
  createTask: (input: { id?: string; title?: string; modelName?: string; version?: number; source?: string }) => Promise<Task>;
  state: State | null;
  verification: Verification | null;
  loading: boolean;
  refreshing: boolean;
  stateError: string;
  refresh: () => Promise<void>;
  refreshHealth: () => Promise<void>;
  notify: (tone: ToastTone, title: string, detail?: string) => void;
  toasts: Toast[];
  dismissToast: (id: number) => void;
};

const AppContext = createContext<AppContextValue | null>(null);

const TASK_KEY = "veriaudit.currentTask";
const ROLE_KEY = "veriaudit.role";

export function AppProvider({ children }: { children: ReactNode }) {
  const [health, setHealth] = useState<Health | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [currentTaskId, setCurrentTaskId] = useState<string>(() => {
    try {
      return localStorage.getItem(TASK_KEY) || "";
    } catch {
      return "";
    }
  });
  const [currentTask, setCurrentTask] = useState<Task | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [verification, setVerification] = useState<Verification | null>(null);
  const [role, setRoleState] = useState<RoleId>(() => {
    try {
      const saved = localStorage.getItem(ROLE_KEY) as RoleId | null;
      return saved && ROLE_ORDER.includes(saved) ? saved : "provider";
    } catch {
      return "provider";
    }
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [stateError, setStateError] = useState("");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(0);
  const requestSequence = useRef(0);

  const notify = useCallback((tone: ToastTone, title: string, detail?: string) => {
    toastId.current += 1;
    const id = toastId.current;
    setToasts((items) => [...items.slice(-3), { id, tone, title, detail }]);
    window.setTimeout(() => setToasts((items) => items.filter((item) => item.id !== id)), 5200);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((items) => items.filter((item) => item.id !== id));
  }, []);

  const loadState = useCallback(async (task: Task | null, signal?: number) => {
    if (!task) {
      setState(null);
      setVerification(null);
      setStateError("");
      return;
    }
    try {
      const [stateResponse, verificationResponse] = await Promise.all([
        api.state(task.id, task.model_name, task.version),
        api.verification(task.id, task.model_name, task.version),
      ]);
      if (signal !== undefined && signal !== requestSequence.current) return;
      setCurrentTask(stateResponse.task);
      setState(stateResponse.state);
      setVerification(verificationResponse.verification);
      setStateError("");
    } catch (error) {
      if (signal !== undefined && signal !== requestSequence.current) return;
      setState(null);
      setVerification(null);
      setStateError(error instanceof Error ? error.message : "无法读取当前审计任务");
    }
  }, []);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const [healthResult, taskResult] = await Promise.all([api.health(), api.tasks()]);
      setHealth(healthResult);
      setTasks(taskResult.tasks);
      let selected = taskResult.tasks.find((task) => task.id === currentTaskId) ?? taskResult.tasks[0] ?? null;
      if (!selected && taskResult.tasks.length === 0) {
        const created = await api.createTask({ id: "demo-001", title: "Qwen3 客服回答审计", modelName: "qwen3-0.6b", version: 1, source: "seed" });
        selected = created.task;
        setTasks([selected]);
      }
      if (selected && selected.id !== currentTaskId) {
        setCurrentTaskId(selected.id);
        try {
          localStorage.setItem(TASK_KEY, selected.id);
        } catch {
          /* storage can be unavailable */
        }
      }
      requestSequence.current += 1;
      await loadState(selected, requestSequence.current);
    } catch (error) {
      notify("error", "无法读取本地服务", error instanceof Error ? error.message : "请确认 Hardhat 与后端已启动");
    } finally {
      setRefreshing(false);
      setLoading(false);
    }
  }, [currentTaskId, loadState, notify]);

  const refreshHealth = useCallback(async () => {
    try {
      setHealth(await api.health());
    } catch {
      /* keep the last known health; the banner explains disconnected state */
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refreshHealth(), 12000);
    return () => window.clearInterval(timer);
    // The initial load only needs to run once; subsequent refreshes are explicit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectTask = useCallback((id: string) => {
    setCurrentTaskId(id);
    try {
      localStorage.setItem(TASK_KEY, id);
    } catch {
      /* ignore */
    }
    const task = tasks.find((item) => item.id === id) ?? null;
    requestSequence.current += 1;
    setLoading(true);
    void loadState(task, requestSequence.current).finally(() => setLoading(false));
  }, [loadState, tasks]);

  const createTask = useCallback(async (input: { id?: string; title?: string; modelName?: string; version?: number; source?: string }) => {
    const created = await api.createTask({
      id: input.id || `audit-${Date.now().toString(36)}`,
      title: input.title,
      modelName: input.modelName || "qwen3-0.6b",
      version: input.version || 1,
      source: input.source || "manual",
    });
    setTasks((items) => [created.task, ...items]);
    setCurrentTaskId(created.task.id);
    try {
      localStorage.setItem(TASK_KEY, created.task.id);
    } catch {
      /* ignore */
    }
    setCurrentTask(created.task);
    requestSequence.current += 1;
    await loadState(created.task, requestSequence.current);
    return created.task;
  }, [loadState]);

  const setRole = useCallback((next: RoleId) => {
    setRoleState(next);
    try {
      localStorage.setItem(ROLE_KEY, next);
    } catch {
      /* ignore */
    }
  }, []);

  const value = useMemo<AppContextValue>(() => ({
    health,
    role,
    setRole,
    tasks,
    currentTask,
    currentTaskId,
    selectTask,
    createTask,
    state,
    verification,
    loading,
    refreshing,
    stateError,
    refresh,
    refreshHealth,
    notify,
    toasts,
    dismissToast,
  }), [health, role, setRole, tasks, currentTask, currentTaskId, selectTask, createTask, state, verification, loading, refreshing, stateError, refresh, refreshHealth, notify, toasts, dismissToast]);

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) throw new Error("useApp must be used inside AppProvider");
  return context;
}

export function roleTitle(role: RoleId) {
  return ROLE_LABELS[role];
}
