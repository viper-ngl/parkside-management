import { DocsPageHeader, DocsPageShell } from '@/components/docs/shell';
import workspaceLayout from '@/layouts/workspace';
import { pageWithLayout } from '@/layoutTypes';
import { loginState } from '@/state';
import { withPermissionCheckSsr } from '@/utils/permissionsManager';
import {
  IconBriefcase,
  IconCheck,
  IconExternalLink,
  IconLink,
  IconLoader2,
  IconPlus,
  IconRefresh,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import axios from 'axios';
import { useRouter } from 'next/router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { useRecoilValue } from 'recoil';

export const getServerSideProps = withPermissionCheckSsr(
  async () => ({ props: {} }),
  ['applications.manage'],
);

type Question = {
  text: string;
  type: 'text' | 'paragraph' | 'multiple' | 'yesno';
  choices: string[];
  required: boolean;
  points: number;
};

type Job = {
  id?: string | number;
  _id?: string;
  createdAt?: string | number;
  title?: string;
  department?: string;
  description?: string;
  min_rank?: number;
  minRank?: number;
  requirements?: string[];
  questions?: Question[];
  active?: boolean;
  auto_close?: boolean;
  close_at?: number | null;
  close_timezone?: string;
};

const emptyForm = () => ({
  title: '',
  department: 'Human Resources',
  description: '',
  minRank: '0',
  autoClose: false,
  closeAt: '',
});

const emptyQuestion = (type: Question['type'] = 'text'): Question => ({
  text: '',
  type,
  choices: type === 'multiple' ? ['', ''] : [],
  required: true,
  points: 5,
});

function jobId(job: Job) {
  return String(job.createdAt ?? job.id ?? job._id ?? '');
}

function dateForInput(timestamp: number, timeZone = 'America/New_York') {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(timestamp * 1000));
  const values = Object.fromEntries(
    parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]),
  );
  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`;
}

function dateToUnix(value: string, timeZone = 'America/New_York') {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute] = match;
  const wallClock = Date.UTC(+year, +month - 1, +day, +hour, +minute);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  let guess = wallClock;
  for (let index = 0; index < 3; index++) {
    const values = Object.fromEntries(
      formatter
        .formatToParts(new Date(guess))
        .filter((part) => part.type !== 'literal')
        .map((part) => [part.type, part.value]),
    );
    const zonedAsUtc = Date.UTC(
      +values.year,
      +values.month - 1,
      +values.day,
      +values.hour,
      +values.minute,
      +values.second,
    );
    guess -= zonedAsUtc - wallClock;
  }
  return Math.floor(guess / 1000);
}

const fieldClass =
  'w-full rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-sm text-zinc-900 outline-none transition focus:border-primary/50 focus:ring-2 focus:ring-primary/15 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white';
const labelClass = 'mb-1.5 block text-xs font-medium text-zinc-500 dark:text-zinc-400';
const panelClass =
  'rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900';

const JobsBuilder: pageWithLayout = () => {
  const router = useRouter();
  const wid = String(router.query.id || '');
  const login = useRecoilValue(loginState);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm());
  const [requirements, setRequirements] = useState<string[]>([]);
  const [requirementInput, setRequirementInput] = useState('');
  const [questions, setQuestions] = useState<Question[]>([]);

  const loadJobs = useCallback(async () => {
    if (!wid) return;
    setLoading(true);
    try {
      const { data } = await axios.get(`/api/workspace/${wid}/jobs`);
      setJobs(Array.isArray(data.jobs) ? data.jobs : []);
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Unable to load Careers positions.');
    } finally {
      setLoading(false);
    }
  }, [wid]);

  useEffect(() => {
    if (router.isReady && wid) void loadJobs();
  }, [router.isReady, wid, loadJobs]);

  const activeCount = useMemo(() => jobs.filter((job) => job.active !== false).length, [jobs]);

  const resetForm = () => {
    setEditingId(null);
    setForm(emptyForm());
    setRequirements([]);
    setRequirementInput('');
    setQuestions([]);
  };

  const editJob = (job: Job) => {
    setEditingId(jobId(job));
    setForm({
      title: job.title || '',
      department: job.department || 'Human Resources',
      description: job.description || '',
      minRank: String(job.min_rank ?? job.minRank ?? 0),
      autoClose: job.auto_close === true,
      closeAt: job.close_at
        ? dateForInput(Number(job.close_at), job.close_timezone || 'America/New_York')
        : '',
    });
    setRequirements(Array.isArray(job.requirements) ? [...job.requirements] : []);
    setQuestions(
      Array.isArray(job.questions)
        ? job.questions.map((question: any) => ({
            text: question.text || question.question || '',
            type: question.type || 'text',
            choices: Array.isArray(question.choices) ? [...question.choices] : [],
            required: question.required !== false,
            points: Math.min(100, Math.max(1, Number(question.points) || 5)),
          }))
        : [],
    );
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const addRequirement = () => {
    const value = requirementInput.trim();
    if (!value) return;
    setRequirements((current) => [...current, value]);
    setRequirementInput('');
  };

  const updateQuestion = (index: number, updates: Partial<Question>) => {
    setQuestions((current) =>
      current.map((question, questionIndex) =>
        questionIndex === index ? { ...question, ...updates } : question,
      ),
    );
  };

  const saveJob = async () => {
    if (!form.title.trim()) return toast.error('Enter a position title.');
    if (!questions.length) return toast.error('Add at least one application question.');
    for (let index = 0; index < questions.length; index++) {
      const question = questions[index];
      if (!question.text.trim()) return toast.error(`Question ${index + 1} needs question text.`);
      if (
        question.type === 'multiple' &&
        question.choices.map((choice) => choice.trim()).filter(Boolean).length < 2
      ) {
        return toast.error(`Question ${index + 1} needs at least two choices.`);
      }
    }

    const closeAt = form.closeAt ? dateToUnix(form.closeAt) : null;
    if (form.autoClose && (!closeAt || closeAt <= Math.floor(Date.now() / 1000))) {
      return toast.error('Choose a future auto-close date.');
    }

    const body: any = {
      title: form.title.trim(),
      department: form.department,
      description: form.description.trim(),
      min_rank: Math.max(0, Number(form.minRank) || 0),
      requirements,
      questions: questions.map((question) => ({
        text: question.text.trim(),
        type: question.type,
        choices:
          question.type === 'multiple'
            ? question.choices.map((choice) => choice.trim()).filter(Boolean)
            : [],
        required: question.required,
        points: Math.min(100, Math.max(1, Number(question.points) || 5)),
      })),
      posted_by: login?.displayname || login?.username || 'Management',
      auto_close: form.autoClose,
      close_at: closeAt,
      close_timezone: 'America/New_York',
    };
    if (editingId) body.id = editingId;

    setSaving(true);
    try {
      await axios({
        url: `/api/workspace/${wid}/jobs`,
        method: editingId ? 'PATCH' : 'POST',
        data: body,
      });
      toast.success(
        editingId ? 'Position updated and synced to Careers.' : 'Position published to Careers.',
      );
      resetForm();
      await loadJobs();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Could not save the position.');
    } finally {
      setSaving(false);
    }
  };

  const toggleJob = async (job: Job) => {
    const id = jobId(job);
    try {
      await axios.patch(`/api/workspace/${wid}/jobs`, {
        id,
        active: job.active === false,
      });
      toast.success(job.active === false ? 'Position reopened.' : 'Position closed.');
      await loadJobs();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Could not update this position.');
    }
  };

  const deleteJob = async (job: Job) => {
    const id = jobId(job);
    if (!window.confirm(`Delete “${job.title || 'this position'}” from the Careers page?`)) return;
    setDeleting(id);
    try {
      await axios.delete(`/api/workspace/${wid}/jobs`, { params: { id } });
      toast.success('Position deleted from Careers.');
      if (editingId === id) resetForm();
      await loadJobs();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Could not delete this position.');
    } finally {
      setDeleting(null);
    }
  };

  return (
    <DocsPageShell className='max-w-7xl'>
      <DocsPageHeader
        title='Careers Job Builder'
        subtitle='Create and manage the live positions displayed on the public Parkside Careers page.'
        action={
          <div className='flex flex-wrap gap-2'>
            <a
              href='https://parksidestore.cc/careers'
              target='_blank'
              rel='noreferrer'
              className='inline-flex items-center gap-2 rounded-xl border border-zinc-200 px-3.5 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800'
            >
              View Careers <IconExternalLink size={15} />
            </a>
            <button
              type='button'
              onClick={() => void loadJobs()}
              className='inline-flex items-center gap-2 rounded-xl border border-zinc-200 px-3.5 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800'
            >
              <IconRefresh size={15} /> Refresh
            </button>
          </div>
        }
      />

      {!login?.discordUser && (
        <div className='mb-5 flex flex-col gap-3 rounded-2xl border border-amber-300/70 bg-amber-50 p-4 dark:border-amber-500/30 dark:bg-amber-500/10 sm:flex-row sm:items-center sm:justify-between'>
          <div>
            <p className='text-sm font-semibold text-amber-950 dark:text-amber-200'>
              Connect Discord to manage Careers
            </p>
            <p className='mt-1 text-xs leading-relaxed text-amber-800 dark:text-amber-300'>
              The Careers service verifies management access through your linked Discord account.
              Connect it in account settings, then return here to load and manage positions.
            </p>
          </div>
          <a
            href='/settings?tab=connections'
            className='inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-amber-900 px-3.5 py-2 text-sm font-semibold text-white transition hover:bg-amber-800 dark:bg-amber-200 dark:text-amber-950 dark:hover:bg-amber-100'
          >
            <IconLink size={15} /> Link Discord
          </a>
        </div>
      )}

      <div className='mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3'>
        <div className={panelClass}>
          <p className='text-xs text-zinc-500'>Total positions</p>
          <p className='mt-2 text-2xl font-semibold text-zinc-900 dark:text-white'>{jobs.length}</p>
        </div>
        <div className={panelClass}>
          <p className='text-xs text-zinc-500'>Published positions</p>
          <p className='mt-2 text-2xl font-semibold text-zinc-900 dark:text-white'>{activeCount}</p>
        </div>
        <div className={panelClass}>
          <p className='text-xs text-zinc-500'>Destination</p>
          <a
            href='https://parksidestore.cc/careers'
            target='_blank'
            rel='noreferrer'
            className='mt-2 inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline'
          >
            Parkside Careers <IconExternalLink size={14} />
          </a>
        </div>
      </div>

      <div className='grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(340px,.9fr)]'>
        <section className={panelClass}>
          <div className='mb-5 flex items-start justify-between gap-3'>
            <div>
              <h2 className='text-base font-semibold text-zinc-900 dark:text-white'>
                {editingId ? 'Edit position' : 'Create a position'}
              </h2>
              <p className='mt-1 text-xs text-zinc-500'>
                Changes are written to the same Careers service used by the public website.
              </p>
            </div>
            {editingId && (
              <button
                type='button'
                onClick={resetForm}
                className='inline-flex items-center gap-1 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs dark:border-zinc-700'
              >
                <IconX size={14} /> Cancel
              </button>
            )}
          </div>

          <div className='space-y-4'>
            <div>
              <label className={labelClass}>Position title</label>
              <input
                className={fieldClass}
                value={form.title}
                maxLength={120}
                onChange={(event) => setForm({ ...form, title: event.target.value })}
                placeholder='e.g. Customer Support Agent'
              />
            </div>
            <div>
              <label className={labelClass}>Department</label>
              <select
                className={fieldClass}
                value={form.department}
                onChange={(event) => setForm({ ...form, department: event.target.value })}
              >
                {[
                  'Human Resources',
                  'Customer Relations',
                  'Operations',
                  'Marketing',
                  'Public Relations',
                  'Corporate Affairs',
                  'General',
                ].map((department) => (
                  <option key={department}>{department}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelClass}>Position description</label>
              <textarea
                className={fieldClass}
                rows={4}
                value={form.description}
                onChange={(event) => setForm({ ...form, description: event.target.value })}
                placeholder='Describe the position and its responsibilities.'
              />
            </div>
            <div>
              <label className={labelClass}>Minimum Roblox group rank</label>
              <input
                className={fieldClass}
                type='number'
                min={0}
                value={form.minRank}
                onChange={(event) => setForm({ ...form, minRank: event.target.value })}
              />
            </div>

            <div className='border-t border-zinc-100 pt-4 dark:border-zinc-800'>
              <div className='mb-2 flex items-center justify-between'>
                <div>
                  <h3 className='text-sm font-semibold text-zinc-900 dark:text-white'>
                    Requirements
                  </h3>
                  <p className='text-xs text-zinc-500'>
                    List qualifications applicants should meet.
                  </p>
                </div>
              </div>
              <div className='flex gap-2'>
                <input
                  className={fieldClass}
                  value={requirementInput}
                  onChange={(event) => setRequirementInput(event.target.value)}
                  onKeyDown={(event) =>
                    event.key === 'Enter' && (event.preventDefault(), addRequirement())
                  }
                  placeholder='Add a requirement'
                />
                <button
                  type='button'
                  onClick={addRequirement}
                  className='inline-flex shrink-0 items-center gap-1 rounded-xl bg-zinc-100 px-3 text-sm font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200'
                >
                  <IconPlus size={15} /> Add
                </button>
              </div>
              {requirements.length > 0 && (
                <ul className='mt-3 space-y-2'>
                  {requirements.map((requirement, index) => (
                    <li
                      key={index}
                      className='flex items-center justify-between gap-2 rounded-lg bg-zinc-50 px-3 py-2 text-sm dark:bg-zinc-800/60'
                    >
                      <span>{requirement}</span>
                      <button
                        type='button'
                        onClick={() =>
                          setRequirements((current) =>
                            current.filter((_, itemIndex) => itemIndex !== index),
                          )
                        }
                        className='text-zinc-400 hover:text-red-500'
                        aria-label='Remove requirement'
                      >
                        <IconX size={15} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className='border-t border-zinc-100 pt-4 dark:border-zinc-800'>
              <div className='mb-3 flex items-center justify-between'>
                <div>
                  <h3 className='text-sm font-semibold text-zinc-900 dark:text-white'>
                    Application questions
                  </h3>
                  <p className='text-xs text-zinc-500'>
                    Each question is scored from 1 to 100 points. The default is 5.
                  </p>
                </div>
                <span className='text-xs text-zinc-400'>{questions.length} questions</span>
              </div>
              <div className='mb-3 flex flex-wrap gap-2'>
                {(
                  [
                    { type: 'text', label: 'Short answer' },
                    { type: 'paragraph', label: 'Paragraph' },
                    { type: 'multiple', label: 'Multiple choice' },
                    { type: 'yesno', label: 'Yes / No' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.type}
                    type='button'
                    onClick={() =>
                      setQuestions((current) => [...current, emptyQuestion(item.type)])
                    }
                    className='rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs font-medium text-zinc-600 hover:border-primary/40 hover:text-primary dark:border-zinc-700 dark:text-zinc-300'
                  >
                    + {item.label}
                  </button>
                ))}
              </div>
              <div className='space-y-3'>
                {questions.map((question, index) => (
                  <div
                    key={index}
                    className='rounded-xl border border-zinc-200 p-3 dark:border-zinc-700'
                  >
                    <div className='mb-3 flex items-center justify-between'>
                      <span className='text-xs font-semibold text-zinc-500'>
                        Question {index + 1}
                      </span>
                      <button
                        type='button'
                        onClick={() =>
                          setQuestions((current) =>
                            current.filter((_, itemIndex) => itemIndex !== index),
                          )
                        }
                        className='text-zinc-400 hover:text-red-500'
                        aria-label='Remove question'
                      >
                        <IconTrash size={15} />
                      </button>
                    </div>
                    <input
                      className={fieldClass}
                      value={question.text}
                      onChange={(event) => updateQuestion(index, { text: event.target.value })}
                      placeholder='Enter the application question'
                    />
                    {question.type === 'multiple' && (
                      <div className='mt-3 space-y-2'>
                        {question.choices.map((choice, choiceIndex) => (
                          <div
                            key={choiceIndex}
                            className='flex gap-2'
                          >
                            <input
                              className={fieldClass}
                              value={choice}
                              onChange={(event) =>
                                updateQuestion(index, {
                                  choices: question.choices.map((item, itemIndex) =>
                                    itemIndex === choiceIndex ? event.target.value : item,
                                  ),
                                })
                              }
                              placeholder={`Option ${choiceIndex + 1}`}
                            />
                            <button
                              type='button'
                              onClick={() =>
                                updateQuestion(index, {
                                  choices: question.choices.filter(
                                    (_, itemIndex) => itemIndex !== choiceIndex,
                                  ),
                                })
                              }
                              className='px-2 text-zinc-400 hover:text-red-500'
                              aria-label='Remove option'
                            >
                              <IconX size={15} />
                            </button>
                          </div>
                        ))}
                        <button
                          type='button'
                          onClick={() =>
                            updateQuestion(index, { choices: [...question.choices, ''] })
                          }
                          className='text-xs font-medium text-primary'
                        >
                          + Add option
                        </button>
                      </div>
                    )}
                    <div className='mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2'>
                      <label className='flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300'>
                        <input
                          type='checkbox'
                          checked={question.required}
                          onChange={(event) =>
                            updateQuestion(index, { required: event.target.checked })
                          }
                        />{' '}
                        Required question
                      </label>
                      <label className='text-xs text-zinc-500'>
                        Maximum points
                        <input
                          className={`${fieldClass} mt-1`}
                          type='number'
                          min={1}
                          max={100}
                          value={question.points}
                          onChange={(event) =>
                            updateQuestion(index, {
                              points: Math.min(100, Math.max(1, Number(event.target.value) || 5)),
                            })
                          }
                        />
                      </label>
                    </div>
                  </div>
                ))}
                {questions.length === 0 && (
                  <p className='rounded-xl border border-dashed border-zinc-300 px-4 py-6 text-center text-xs text-zinc-500 dark:border-zinc-700'>
                    Add at least one question to publish this position.
                  </p>
                )}
              </div>
            </div>

            <div className='border-t border-zinc-100 pt-4 dark:border-zinc-800'>
              <label className='flex items-center gap-2 text-sm font-medium text-zinc-800 dark:text-zinc-200'>
                <input
                  type='checkbox'
                  checked={form.autoClose}
                  onChange={(event) => setForm({ ...form, autoClose: event.target.checked })}
                />{' '}
                Automatically close applications
              </label>
              {form.autoClose && (
                <div className='mt-3'>
                  <label className={labelClass}>Close date and time (New York)</label>
                  <input
                    className={fieldClass}
                    type='datetime-local'
                    value={form.closeAt}
                    onChange={(event) => setForm({ ...form, closeAt: event.target.value })}
                  />
                </div>
              )}
            </div>

            <div className='flex flex-wrap gap-2 pt-1'>
              <button
                type='button'
                onClick={() => void saveJob()}
                disabled={saving}
                className='inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-primary/90 disabled:opacity-50'
              >
                {saving ? (
                  <IconLoader2
                    size={16}
                    className='animate-spin'
                  />
                ) : (
                  <IconCheck size={16} />
                )}
                {saving ? 'Saving…' : editingId ? 'Save changes' : 'Publish position'}
              </button>
              <button
                type='button'
                onClick={resetForm}
                className='rounded-xl border border-zinc-200 px-4 py-2.5 text-sm font-medium text-zinc-600 dark:border-zinc-700 dark:text-zinc-300'
              >
                Clear form
              </button>
            </div>
          </div>
        </section>

        <section className={panelClass}>
          <div className='mb-4 flex items-center justify-between gap-3'>
            <div>
              <h2 className='text-base font-semibold text-zinc-900 dark:text-white'>
                Published positions
              </h2>
              <p className='mt-1 text-xs text-zinc-500'>
                These listings are served on parksidestore.cc/careers.
              </p>
            </div>
            <span className='rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'>
              {jobs.length}
            </span>
          </div>
          {loading ? (
            <div className='flex items-center justify-center gap-2 py-10 text-sm text-zinc-500'>
              <IconLoader2
                className='animate-spin'
                size={17}
              />{' '}
              Loading positions…
            </div>
          ) : jobs.length === 0 ? (
            <div className='rounded-xl border border-dashed border-zinc-300 px-4 py-10 text-center dark:border-zinc-700'>
              <IconBriefcase
                className='mx-auto mb-2 text-zinc-400'
                size={22}
              />
              <p className='text-sm font-medium text-zinc-700 dark:text-zinc-200'>
                No positions published
              </p>
              <p className='mt-1 text-xs text-zinc-500'>
                Create your first position using the builder.
              </p>
            </div>
          ) : (
            <div className='space-y-3'>
              {jobs.map((job) => {
                const id = jobId(job);
                const active = job.active !== false;
                return (
                  <article
                    key={id}
                    className='rounded-xl border border-zinc-200 p-3.5 dark:border-zinc-700'
                  >
                    <div className='flex items-start justify-between gap-3'>
                      <div className='min-w-0'>
                        <h3 className='truncate text-sm font-semibold text-zinc-900 dark:text-white'>
                          {job.title || 'Untitled position'}
                        </h3>
                        <p className='mt-1 text-xs text-zinc-500'>{job.department || 'General'}</p>
                        <span
                          className={`mt-2 inline-flex rounded-full px-2 py-1 text-[11px] font-medium ${active ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800'}`}
                        >
                          {active ? 'Published' : 'Closed'}
                        </span>
                      </div>
                      <div className='flex shrink-0 gap-1'>
                        <button
                          type='button'
                          onClick={() => editJob(job)}
                          className='rounded-lg border border-zinc-200 px-2.5 py-2 text-xs font-medium dark:border-zinc-700'
                        >
                          Edit
                        </button>
                        <button
                          type='button'
                          onClick={() => void toggleJob(job)}
                          className='rounded-lg border border-zinc-200 px-2.5 py-2 text-xs font-medium dark:border-zinc-700'
                        >
                          {active ? 'Close' : 'Reopen'}
                        </button>
                        <button
                          type='button'
                          disabled={deleting === id}
                          onClick={() => void deleteJob(job)}
                          className='rounded-lg border border-red-200 px-2.5 py-2 text-xs font-medium text-red-600 disabled:opacity-50 dark:border-red-900/60 dark:text-red-400'
                        >
                          {deleting === id ? '…' : 'Delete'}
                        </button>
                      </div>
                    </div>
                    <p className='mt-3 line-clamp-2 text-xs leading-relaxed text-zinc-500'>
                      {job.description || 'No description provided.'}
                    </p>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </DocsPageShell>
  );
};

JobsBuilder.layout = workspaceLayout;
export default JobsBuilder;
