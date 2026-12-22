/**
 * ScheduleAssistantPage — Liminnality Assistant: schedule, fab/shop ordering, notes, texts, who to call.
 * Chats and projects are saved per user. Answers read the operations board (jobs, shop checklist, notes, texts).
 * API: /schedule-chat
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Drawer,
  IconButton,
  InputBase,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  ListSubheader,
  Menu,
  MenuItem,
  Paper,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import {
  ArrowUpward as SendIcon,
  AutoAwesome as AssistantIcon,
  Check as CopiedIcon,
  ContentCopy as CopyIcon,
  CreateNewFolderOutlined as NewProjectIcon,
  EditOutlined as EditIcon,
  EditNote as NewChatIcon,
  FolderOutlined as ProjectIcon,
  Menu as PanelIcon,
  MoreHoriz as MoreIcon,
  OpenInNew as OpenJobIcon,
  Sms as SmsIcon,
} from '@mui/icons-material';
import toast from 'react-hot-toast';
import ChatText from '../components/scheduleAssistant/ChatText';
import { openJobOverlay } from '../voice/jobOverlayBus';
import { stripDraftMarkers } from '../utils/chatMarkdown';
import {
  chatSummaryOf,
  createScheduleProject,
  deleteScheduleChat,
  deleteScheduleProject,
  fetchScheduleChat,
  fetchScheduleChats,
  scheduleChatError,
  sendScheduleChatMessage,
  sendScheduleCustomerText,
  startScheduleChat,
  updateScheduleChat,
  updateScheduleProject,
  type ScheduleChat,
  type ScheduleChatDraft,
  type ScheduleChatProject,
  type ScheduleChatSummary,
} from '../utils/scheduleChatApi';

const PANEL_WIDTH = 264;
const CONTENT_WIDTH = 780;

const SUGGESTIONS = [
  "What's coming up?",
  'Who is next on the schedule?',
  'Who should I reach out to?',
  'Whose balusters are we waiting to order?',
  'Who is waiting on materials?',
  'Who said they are ready?',
];

type MenuTarget = { anchor: HTMLElement; chat?: ScheduleChatSummary; project?: ScheduleChatProject };
type ConfirmState = {
  title: string;
  body: string;
  detail?: string;
  confirmLabel?: string;
  confirmColor?: 'error' | 'primary';
  action: () => Promise<void>;
};

function byName(a: ScheduleChatProject, b: ScheduleChatProject) {
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
}

function PanelLabel({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', px: 2, pt: 2, pb: 0.5 }}>
      <Typography
        variant="caption"
        sx={{ textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 600, color: 'text.secondary' }}
      >
        {children}
      </Typography>
      {action}
    </Box>
  );
}

function PanelRow({
  label,
  icon,
  selected,
  indent,
  onClick,
  onMore,
}: {
  label: string;
  icon?: ReactNode;
  selected?: boolean;
  indent?: boolean;
  onClick: () => void;
  onMore?: (anchor: HTMLElement) => void;
}) {
  return (
    <ListItemButton
      selected={selected}
      onClick={onClick}
      sx={{
        mx: 1,
        borderRadius: 1.5,
        pl: indent ? 4.5 : 1.5,
        pr: 0.5,
        minHeight: 36,
        '& .row-more': { opacity: selected ? 1 : 0 },
        '&:hover .row-more, & .row-more:focus-visible': { opacity: 1 },
      }}
    >
      {icon ? <ListItemIcon sx={{ minWidth: 30 }}>{icon}</ListItemIcon> : null}
      <ListItemText primary={label} slotProps={{ primary: { noWrap: true, sx: { fontSize: '0.875rem' } } }} />
      {onMore ? (
        <IconButton
          className="row-more"
          size="small"
          aria-label={`More for ${label}`}
          onClick={(event) => {
            event.stopPropagation();
            onMore(event.currentTarget);
          }}
        >
          <MoreIcon fontSize="small" />
        </IconButton>
      ) : null}
    </ListItemButton>
  );
}

function ProjectDialog({
  project,
  onClose,
  onSave,
}: {
  project?: ScheduleChatProject;
  onClose: () => void;
  onSave: (values: { name: string; instructions: string }) => Promise<void>;
}) {
  const [name, setName] = useState(project?.name || '');
  const [instructions, setInstructions] = useState(project?.instructions || '');
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      await onSave({ name: name.trim(), instructions: instructions.trim() });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={saving ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{project ? 'Edit project' : 'New project'}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: '8px !important' }}>
        <TextField
          label="Project name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoFocus
          fullWidth
          slotProps={{ htmlInput: { maxLength: 80 } }}
        />
        <TextField
          label="Instructions (optional)"
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
          multiline
          minRows={4}
          fullWidth
          helperText="The assistant follows these in every chat in this project. For example: only Joe's crew, or focus on jobs waiting on materials."
          slotProps={{ htmlInput: { maxLength: 2000 } }}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => void save()} disabled={!name.trim() || saving}>
          {project ? 'Save' : 'Create project'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function RenameDialog({
  chat,
  onClose,
  onSave,
}: {
  chat: ScheduleChatSummary;
  onClose: () => void;
  onSave: (title: string) => Promise<void>;
}) {
  const [title, setTitle] = useState(chat.title);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      await onSave(title.trim());
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onClose={saving ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle>Rename chat</DialogTitle>
      <DialogContent sx={{ pt: '8px !important' }}>
        <TextField
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void save();
            }
          }}
          autoFocus
          fullWidth
          slotProps={{ htmlInput: { maxLength: 120 } }}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => void save()} disabled={!title.trim() || saving}>
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function ConfirmDialog({ state, onClose }: { state: ConfirmState; onClose: () => void }) {
  const [working, setWorking] = useState(false);
  const run = async () => {
    setWorking(true);
    try {
      await state.action();
      onClose();
    } catch {
      // Caller toasts; keep the dialog open so they can cancel or try again.
    } finally {
      setWorking(false);
    }
  };
  return (
    <Dialog open onClose={working ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{state.title}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary">
          {state.body}
        </Typography>
        {state.detail ? (
          <Paper variant="outlined" sx={{ mt: 1.5, p: 1.5, borderRadius: 2, bgcolor: 'action.hover' }}>
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>
              {state.detail}
            </Typography>
          </Paper>
        ) : null}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={working}>
          Cancel
        </Button>
        <Button
          color={state.confirmColor || 'error'}
          variant="contained"
          onClick={() => void run()}
          disabled={working}
        >
          {working ? <CircularProgress size={18} color="inherit" /> : (state.confirmLabel || 'Delete')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export default function ScheduleAssistantPage() {
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down('md'));
  const [params, setParams] = useSearchParams();
  const chatParam = params.get('chat') || '';
  const projectParam = chatParam ? '' : params.get('project') || '';

  const [projects, setProjects] = useState<ScheduleChatProject[]>([]);
  const [chats, setChats] = useState<ScheduleChatSummary[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [chat, setChat] = useState<ScheduleChat | null>(null);
  const [chatLoading, setChatLoading] = useState(false);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<{ view: string; text: string } | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const [projectDialog, setProjectDialog] = useState<{ project?: ScheduleChatProject } | null>(null);
  const [renameTarget, setRenameTarget] = useState<ScheduleChatSummary | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [copiedId, setCopiedId] = useState('');
  const [sentDraftKeys, setSentDraftKeys] = useState<string[]>([]);

  const view = chatParam ? `chat:${chatParam}` : `project:${projectParam}`;
  const viewRef = useRef(view);
  viewRef.current = view;
  const chatIdRef = useRef<string | null>(null);
  chatIdRef.current = chat?.id || null;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const go = useCallback(
    (next: { chat?: string; project?: string }) => {
      const search = new URLSearchParams();
      if (next.chat) search.set('chat', next.chat);
      else if (next.project) search.set('project', next.project);
      setParams(search);
      setPanelOpen(false);
    },
    [setParams],
  );

  useEffect(() => {
    let cancelled = false;
    fetchScheduleChats()
      .then((data) => {
        if (cancelled) return;
        setProjects([...data.projects].sort(byName));
        setChats(data.chats);
      })
      .catch((error) => {
        if (!cancelled) toast.error(scheduleChatError(error, 'Could not load your chats.'));
      })
      .finally(() => {
        if (!cancelled) setListLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!chatParam) {
      setChat(null);
      return undefined;
    }
    if (chatIdRef.current === chatParam) return undefined;
    let cancelled = false;
    setChatLoading(true);
    fetchScheduleChat(chatParam)
      .then((loaded) => {
        if (!cancelled) setChat(loaded);
      })
      .catch((error) => {
        if (cancelled) return;
        toast.error(scheduleChatError(error, 'That chat could not be opened.'));
        setParams(new URLSearchParams(), { replace: true });
      })
      .finally(() => {
        if (!cancelled) setChatLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [chatParam, setParams]);

  useEffect(() => {
    if (listLoading || !projectParam) return;
    if (!projects.some((project) => project.id === projectParam)) {
      setParams(new URLSearchParams(), { replace: true });
    }
  }, [listLoading, projectParam, projects, setParams]);

  useEffect(() => {
    inputRef.current?.focus();
  }, [view]);

  const activeProjectId = chatParam ? chat?.projectId || null : projectParam || null;
  const activeProject = projects.find((project) => project.id === activeProjectId) || null;
  const recents = useMemo(() => chats.filter((row) => !row.projectId), [chats]);
  const projectChats = useMemo(
    () => (activeProjectId ? chats.filter((row) => row.projectId === activeProjectId) : []),
    [activeProjectId, chats],
  );
  const messages = chatParam && chat?.id === chatParam ? chat.messages : [];
  const pendingHere = pending && pending.view === view ? pending.text : null;

  useEffect(() => {
    const box = scrollRef.current;
    if (box) box.scrollTo?.({ top: box.scrollHeight, behavior: 'smooth' });
  }, [messages.length, pendingHere]);

  const send = async (raw: string) => {
    const text = raw.trim();
    if (!text || sending) return;
    const startedOn = view;
    setSending(true);
    setPending({ view: startedOn, text });
    setInput('');
    try {
      const next = chatParam
        ? await sendScheduleChatMessage(chatParam, text)
        : await startScheduleChat(text, activeProjectId);
      setChats((prev) => [chatSummaryOf(next), ...prev.filter((row) => row.id !== next.id)]);
      if (viewRef.current === startedOn) {
        setChat(next);
        if (!chatParam) go({ chat: next.id });
      }
    } catch (error) {
      toast.error(scheduleChatError(error, 'The assistant could not answer.'));
      if (viewRef.current === startedOn) setInput(text);
    } finally {
      setSending(false);
      setPending(null);
    }
  };

  const closeMenu = () => setMenu(null);

  const moveChat = async (target: ScheduleChatSummary, projectId: string | null) => {
    closeMenu();
    try {
      const updated = await updateScheduleChat(target.id, { projectId });
      setChats((prev) => prev.map((row) => (row.id === updated.id ? { ...row, projectId: updated.projectId } : row)));
      setChat((prev) => (prev && prev.id === updated.id ? { ...prev, projectId: updated.projectId } : prev));
    } catch (error) {
      toast.error(scheduleChatError(error, 'Could not move the chat.'));
    }
  };

  const renameChat = async (target: ScheduleChatSummary, title: string) => {
    try {
      const updated = await updateScheduleChat(target.id, { title });
      setChats((prev) => prev.map((row) => (row.id === updated.id ? { ...row, title: updated.title } : row)));
      setChat((prev) => (prev && prev.id === updated.id ? { ...prev, title: updated.title } : prev));
      setRenameTarget(null);
    } catch (error) {
      toast.error(scheduleChatError(error, 'Could not rename the chat.'));
    }
  };

  const draftKey = (messageId: string, draft: ScheduleChatDraft, index: number) =>
    draft.id || `${messageId}:${draft.jobId || 'none'}:${index}`;

  const resolveDraftJobId = (draft: ScheduleChatDraft, jobs?: ScheduleChat['messages'][number]['jobs']) => {
    if (draft.jobId) return draft.jobId;
    const list = jobs || [];
    const byLabel = list.find((job) => job.label.toLowerCase() === draft.label.toLowerCase());
    if (byLabel) return byLabel.jobId;
    if (list.length === 1) return list[0].jobId;
    return null;
  };

  const askSendDraft = (draft: ScheduleChatDraft, key: string, jobId: string | null) => {
    if (!jobId) {
      toast.error('This draft is not linked to a job, so it cannot be sent from here.');
      return;
    }
    const where = draft.phoneLast4
      ? `${draft.label} (number ending in ${draft.phoneLast4})`
      : draft.label;
    setConfirm({
      title: 'Send this text?',
      body: `This sends the draft to ${where} over Twilio. Are you sure?`,
      detail: draft.body,
      confirmLabel: 'Yes, send',
      confirmColor: 'primary',
      action: async () => {
        try {
          const result = await sendScheduleCustomerText(jobId, draft.body);
          setSentDraftKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
          toast.success(
            result.phoneLast4
              ? `Text sent to ${result.label || draft.label} (···${result.phoneLast4})`
              : `Text sent to ${result.label || draft.label}`,
          );
        } catch (error) {
          toast.error(scheduleChatError(error, 'Could not send the text.'));
          throw error;
        }
      },
    });
  };

  const askDeleteChat = (target: ScheduleChatSummary) => {
    closeMenu();
    setConfirm({
      title: 'Delete chat?',
      body: `"${target.title}" will be deleted for good.`,
      confirmLabel: 'Delete',
      confirmColor: 'error',
      action: async () => {
        try {
          await deleteScheduleChat(target.id);
          setChats((prev) => prev.filter((row) => row.id !== target.id));
          if (chatParam === target.id) go(target.projectId ? { project: target.projectId } : {});
        } catch (error) {
          toast.error(scheduleChatError(error, 'Could not delete the chat.'));
        }
      },
    });
  };

  const saveProject = async (values: { name: string; instructions: string }) => {
    const editing = projectDialog?.project;
    try {
      if (editing) {
        const updated = await updateScheduleProject(editing.id, values);
        setProjects((prev) => prev.map((row) => (row.id === updated.id ? updated : row)).sort(byName));
      } else {
        const created = await createScheduleProject(values.name, values.instructions);
        setProjects((prev) => [...prev, created].sort(byName));
        go({ project: created.id });
      }
      setProjectDialog(null);
    } catch (error) {
      toast.error(scheduleChatError(error, 'Could not save the project.'));
    }
  };

  const askDeleteProject = (target: ScheduleChatProject) => {
    closeMenu();
    setConfirm({
      title: 'Delete project?',
      body: `"${target.name}" will be deleted. Its chats stay and move to Recents.`,
      action: async () => {
        try {
          await deleteScheduleProject(target.id);
          setProjects((prev) => prev.filter((row) => row.id !== target.id));
          setChats((prev) => prev.map((row) => (row.projectId === target.id ? { ...row, projectId: null } : row)));
          setChat((prev) => (prev && prev.projectId === target.id ? { ...prev, projectId: null } : prev));
          if (projectParam === target.id) go({});
        } catch (error) {
          toast.error(scheduleChatError(error, 'Could not delete the project.'));
        }
      },
    });
  };

  const copyReply = (id: string, text: string) => {
    navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopiedId(id);
        window.setTimeout(() => setCopiedId((current) => (current === id ? '' : current)), 1500);
      })
      .catch(() => toast.error('Could not copy.'));
  };

  const panel = (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', width: PANEL_WIDTH }}>
      <Box sx={{ p: 1.5, pb: 0.5 }}>
        <Button
          fullWidth
          variant="outlined"
          startIcon={<NewChatIcon />}
          onClick={() => go({})}
          sx={{ justifyContent: 'flex-start', textTransform: 'none', borderRadius: 2 }}
        >
          New chat
        </Button>
      </Box>
      <Box sx={{ flex: 1, overflow: 'auto', pb: 2 }}>
        <PanelLabel
          action={(
            <Tooltip title="New project">
              <IconButton size="small" aria-label="New project" onClick={() => setProjectDialog({})}>
                <NewProjectIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
        >
          Projects
        </PanelLabel>
        {!listLoading && projects.length === 0 ? (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', px: 2, pb: 1 }}>
            Group chats and give them standing instructions.
          </Typography>
        ) : null}
        <List dense disablePadding>
          {projects.map((project) => (
            <Fragment key={project.id}>
              <PanelRow
                label={project.name}
                icon={<ProjectIcon fontSize="small" />}
                selected={projectParam === project.id}
                onClick={() => go({ project: project.id })}
                onMore={(anchor) => setMenu({ anchor, project })}
              />
              {activeProjectId === project.id
                ? projectChats.map((row) => (
                  <PanelRow
                    key={row.id}
                    indent
                    label={row.title}
                    selected={chatParam === row.id}
                    onClick={() => go({ chat: row.id })}
                    onMore={(anchor) => setMenu({ anchor, chat: row })}
                  />
                ))
                : null}
            </Fragment>
          ))}
        </List>
        <PanelLabel>Recents</PanelLabel>
        {listLoading ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
            <CircularProgress size={20} />
          </Box>
        ) : null}
        {!listLoading && recents.length === 0 ? (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', px: 2 }}>
            No chats yet.
          </Typography>
        ) : null}
        <List dense disablePadding>
          {recents.map((row) => (
            <PanelRow
              key={row.id}
              label={row.title}
              selected={chatParam === row.id}
              onClick={() => go({ chat: row.id })}
              onMore={(anchor) => setMenu({ anchor, chat: row })}
            />
          ))}
        </List>
      </Box>
    </Box>
  );

  const headerTitle = chatParam ? chat?.title || 'Chat' : activeProject ? activeProject.name : 'Liminnality Assistant';
  const showIntro = !chatParam && !pendingHere;

  return (
    <Box
      sx={{
        display: 'flex',
        height: { xs: 'calc(100dvh - 80px)', sm: 'calc(100dvh - 96px)', md: 'calc(100dvh - 112px)' },
        minHeight: 420,
        border: 1,
        borderColor: 'divider',
        borderRadius: 2,
        overflow: 'hidden',
        bgcolor: 'background.paper',
      }}
    >
      {narrow ? (
        <Drawer open={panelOpen} onClose={() => setPanelOpen(false)}>
          {panel}
        </Drawer>
      ) : (
        <Box sx={{ flexShrink: 0, borderRight: 1, borderColor: 'divider', bgcolor: alpha(theme.palette.text.primary, 0.02) }}>
          {panel}
        </Box>
      )}

      <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: { xs: 1, md: 2 }, py: 1, borderBottom: 1, borderColor: 'divider', minHeight: 52 }}>
          {narrow ? (
            <IconButton aria-label="Chats and projects" onClick={() => setPanelOpen(true)}>
              <PanelIcon />
            </IconButton>
          ) : null}
          <Box sx={{ minWidth: 0, flex: 1, display: 'flex', alignItems: 'center', gap: 1 }}>
            {chatParam && activeProject ? (
              <>
                <Button
                  size="small"
                  startIcon={<ProjectIcon fontSize="small" />}
                  onClick={() => go({ project: activeProject.id })}
                  sx={{ textTransform: 'none', color: 'text.secondary', minWidth: 0, flexShrink: 1 }}
                >
                  <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {activeProject.name}
                  </Box>
                </Button>
                <Typography color="text.secondary">/</Typography>
              </>
            ) : null}
            <Typography variant="subtitle1" noWrap sx={{ fontWeight: 600, minWidth: 0 }}>
              {headerTitle}
            </Typography>
          </Box>
          {chatParam && chat ? (
            <IconButton aria-label="Chat options" onClick={(event) => setMenu({ anchor: event.currentTarget, chat: chatSummaryOf(chat) })}>
              <MoreIcon />
            </IconButton>
          ) : null}
          {!chatParam && activeProject ? (
            <Button
              size="small"
              startIcon={<EditIcon fontSize="small" />}
              onClick={() => setProjectDialog({ project: activeProject })}
              sx={{ textTransform: 'none' }}
            >
              Edit project
            </Button>
          ) : null}
        </Box>

        <Box ref={scrollRef} sx={{ flex: 1, overflow: 'auto' }}>
          <Box sx={{ maxWidth: CONTENT_WIDTH, mx: 'auto', px: { xs: 2, md: 3 }, py: 3 }}>
            {chatLoading && chatParam && !messages.length ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
                <CircularProgress size={28} />
              </Box>
            ) : null}

            {showIntro ? (
              <Box sx={{ textAlign: 'center', pt: { xs: 4, md: 8 }, pb: 3 }}>
                {activeProject ? (
                  <ProjectIcon sx={{ fontSize: 40, color: 'text.secondary' }} />
                ) : (
                  <AssistantIcon sx={{ fontSize: 40, color: 'primary.main' }} />
                )}
                <Typography variant="h5" sx={{ fontWeight: 700, mt: 1 }}>
                  {activeProject ? activeProject.name : "What's coming up?"}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1, maxWidth: 520, mx: 'auto' }}>
                  Ask about the schedule, fab ordering, or who to call. Answers come from jobs, the shop checklist, notes, texts, and the calendar.
                </Typography>
                {activeProject?.instructions ? (
                  <Paper variant="outlined" sx={{ mt: 2.5, p: 2, textAlign: 'left', borderRadius: 2 }}>
                    <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
                      Project instructions
                    </Typography>
                    <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', mt: 0.5 }}>
                      {activeProject.instructions}
                    </Typography>
                  </Paper>
                ) : null}
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, justifyContent: 'center', mt: 3 }}>
                  {SUGGESTIONS.map((suggestion) => (
                    <Chip
                      key={suggestion}
                      label={suggestion}
                      variant="outlined"
                      onClick={() => void send(suggestion)}
                      disabled={sending}
                      sx={{ borderRadius: 4 }}
                    />
                  ))}
                </Box>
                {activeProject && projectChats.length ? (
                  <Box sx={{ mt: 4, textAlign: 'left' }}>
                    <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
                      Chats in this project
                    </Typography>
                    <List dense sx={{ mt: 0.5 }}>
                      {projectChats.map((row) => (
                        <ListItemButton key={row.id} onClick={() => go({ chat: row.id })} sx={{ borderRadius: 1.5 }}>
                          <ListItemText
                            primary={row.title}
                            secondary={row.updatedAt ? new Date(row.updatedAt).toLocaleDateString() : undefined}
                            slotProps={{ primary: { noWrap: true } }}
                          />
                        </ListItemButton>
                      ))}
                    </List>
                  </Box>
                ) : null}
              </Box>
            ) : null}

            {messages.map((message) =>
              message.role === 'user' ? (
                <Box key={message.id} sx={{ display: 'flex', justifyContent: 'flex-end', mb: 3 }}>
                  <Box
                    sx={{
                      maxWidth: '80%',
                      px: 2,
                      py: 1.25,
                      borderRadius: '18px',
                      bgcolor: alpha(theme.palette.text.primary, 0.08),
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                    }}
                  >
                    {message.content}
                  </Box>
                </Box>
              ) : (
                <Box key={message.id} sx={{ mb: 3.5 }}>
                  <ChatText text={message.drafts?.length ? stripDraftMarkers(message.content) : message.content} />
                  {message.drafts?.length ? (
                    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, mt: 1.5 }}>
                      {message.drafts.map((draft, index) => {
                        const key = draftKey(message.id, draft, index);
                        const sent = sentDraftKeys.includes(key);
                        const jobId = resolveDraftJobId(draft, message.jobs);
                        return (
                          <Paper
                            key={key}
                            variant="outlined"
                            sx={{ px: 1.25, py: 1, borderRadius: 1.5, bgcolor: alpha(theme.palette.primary.main, 0.04) }}
                          >
                            <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
                              Text draft · {draft.label}
                              {draft.phoneLast4 ? ` · ···${draft.phoneLast4}` : ''}
                            </Typography>
                            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', mt: 0.5, mb: 0.75, fontSize: 13 }}>
                              {draft.body}
                            </Typography>
                            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, alignItems: 'center' }}>
                              <Button
                                size="small"
                                variant="contained"
                                startIcon={<SmsIcon sx={{ fontSize: '14px !important' }} />}
                                disabled={sent || !jobId}
                                onClick={() => askSendDraft(draft, key, jobId)}
                                sx={{
                                  minHeight: 26,
                                  px: 1,
                                  py: 0,
                                  fontSize: 12,
                                  lineHeight: 1.2,
                                  textTransform: 'none',
                                  '& .MuiButton-startIcon': { mr: 0.5 },
                                }}
                              >
                                {sent ? 'Sent' : 'Send'}
                              </Button>
                              {jobId ? (
                                <Button
                                  size="small"
                                  onClick={() => openJobOverlay({ jobId, tab: 'messages' })}
                                  sx={{ minHeight: 26, px: 1, py: 0, fontSize: 12, textTransform: 'none' }}
                                >
                                  Messages
                                </Button>
                              ) : (
                                <Typography variant="caption" color="text.secondary">
                                  Not linked to a job
                                </Typography>
                              )}
                            </Box>
                          </Paper>
                        );
                      })}
                    </Box>
                  ) : null}
                  {message.jobs?.length ? (
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mt: 1.5 }}>
                      {message.jobs.map((job) => (
                        <Chip
                          key={job.jobId}
                          size="small"
                          variant="outlined"
                          icon={<OpenJobIcon sx={{ fontSize: 14 }} />}
                          label={job.label}
                          onClick={() => openJobOverlay({ jobId: job.jobId, tab: 'overview' })}
                        />
                      ))}
                    </Box>
                  ) : null}
                  <Box sx={{ mt: 0.5 }}>
                    <Tooltip title={copiedId === message.id ? 'Copied' : 'Copy'}>
                      <IconButton size="small" aria-label="Copy answer" onClick={() => copyReply(message.id, message.content)}>
                        {copiedId === message.id ? <CopiedIcon fontSize="small" /> : <CopyIcon fontSize="small" />}
                      </IconButton>
                    </Tooltip>
                  </Box>
                </Box>
              ),
            )}

            {pendingHere ? (
              <>
                <Box sx={{ display: 'flex', justifyContent: 'flex-end', mb: 3 }}>
                  <Box
                    sx={{
                      maxWidth: '80%',
                      px: 2,
                      py: 1.25,
                      borderRadius: '18px',
                      bgcolor: alpha(theme.palette.text.primary, 0.08),
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                    }}
                  >
                    {pendingHere}
                  </Box>
                </Box>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, color: 'text.secondary', mb: 3 }}>
                  <CircularProgress size={18} />
                  <Typography variant="body2">Reading notes, texts, and the calendar…</Typography>
                </Box>
              </>
            ) : null}
          </Box>
        </Box>

        <Box sx={{ px: { xs: 1.5, md: 3 }, pb: 1.5, pt: 1 }}>
          <Paper
            variant="outlined"
            sx={{
              maxWidth: CONTENT_WIDTH,
              mx: 'auto',
              borderRadius: '24px',
              display: 'flex',
              alignItems: 'flex-end',
              gap: 1,
              pl: 2.5,
              pr: 1,
              py: 1,
            }}
          >
            <InputBase
              inputRef={inputRef}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void send(input);
                }
              }}
              placeholder={activeProject ? `Ask about ${activeProject.name}` : 'Ask Liminnality Assistant'}
              multiline
              maxRows={8}
              fullWidth
              sx={{ py: 0.75 }}
              inputProps={{ 'aria-label': 'Message Liminnality Assistant', maxLength: 4000 }}
            />
            <IconButton
              aria-label="Send"
              onClick={() => void send(input)}
              disabled={!input.trim() || sending}
              sx={{
                bgcolor: 'primary.main',
                color: 'primary.contrastText',
                '&:hover': { bgcolor: 'primary.dark' },
                '&.Mui-disabled': { bgcolor: 'action.disabledBackground', color: 'action.disabled' },
              }}
            >
              {sending ? <CircularProgress size={18} color="inherit" /> : <SendIcon fontSize="small" />}
            </IconButton>
          </Paper>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', textAlign: 'center', mt: 0.75 }}>
            Answers come from what is written in the system. Check before you call a customer.
          </Typography>
        </Box>
      </Box>

      <Menu anchorEl={menu?.anchor || null} open={Boolean(menu)} onClose={closeMenu}>
        {menu?.chat
          ? [
            <MenuItem
              key="rename"
              onClick={() => {
                setRenameTarget(menu.chat || null);
                closeMenu();
              }}
            >
              Rename
            </MenuItem>,
            projects.some((project) => project.id !== menu.chat?.projectId) ? (
              <ListSubheader key="move-label" sx={{ lineHeight: '32px' }}>
                Move to project
              </ListSubheader>
            ) : null,
            ...projects
              .filter((project) => project.id !== menu.chat?.projectId)
              .map((project) => (
                <MenuItem key={`move-${project.id}`} onClick={() => void moveChat(menu.chat as ScheduleChatSummary, project.id)}>
                  <ListItemIcon>
                    <ProjectIcon fontSize="small" />
                  </ListItemIcon>
                  {project.name}
                </MenuItem>
              )),
            menu.chat.projectId ? (
              <MenuItem key="out" onClick={() => void moveChat(menu.chat as ScheduleChatSummary, null)}>
                Remove from project
              </MenuItem>
            ) : null,
            <Divider key="divider" />,
            <MenuItem key="delete" onClick={() => askDeleteChat(menu.chat as ScheduleChatSummary)} sx={{ color: 'error.main' }}>
              Delete
            </MenuItem>,
          ]
          : null}
        {menu?.project
          ? [
            <MenuItem
              key="edit"
              onClick={() => {
                setProjectDialog({ project: menu.project });
                closeMenu();
              }}
            >
              Edit project
            </MenuItem>,
            <MenuItem key="delete" onClick={() => askDeleteProject(menu.project as ScheduleChatProject)} sx={{ color: 'error.main' }}>
              Delete project
            </MenuItem>,
          ]
          : null}
      </Menu>

      {projectDialog ? (
        <ProjectDialog
          key={projectDialog.project?.id || 'new'}
          project={projectDialog.project}
          onClose={() => setProjectDialog(null)}
          onSave={saveProject}
        />
      ) : null}
      {renameTarget ? (
        <RenameDialog
          key={renameTarget.id}
          chat={renameTarget}
          onClose={() => setRenameTarget(null)}
          onSave={(title) => renameChat(renameTarget, title)}
        />
      ) : null}
      {confirm ? <ConfirmDialog state={confirm} onClose={() => setConfirm(null)} /> : null}
    </Box>
  );
}
