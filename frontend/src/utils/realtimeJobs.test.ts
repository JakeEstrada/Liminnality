import { describe, expect, it } from 'vitest';
import { applyJobRealtimeToList } from './realtimeJobs';
import { stageConflictMessage } from './stageConflict';

const keep = () => true;

describe('stage updates from the socket', () => {
  it('does not move a job backward when a delayed event has an older version', () => {
    const current = [{ _id: 'job-1', stage: 'TAKEOFF_COMPLETE', stageVersion: 3, title: 'Rail' }];
    const next = applyJobRealtimeToList(
      current,
      {
        entityId: 'job-1',
        patch: { _id: 'job-1', stage: 'JOB_PREP', stageVersion: 1, title: 'Rail revised' },
      },
      keep,
    );
    expect(next[0].stage).toBe('TAKEOFF_COMPLETE');
    expect(next[0].stageVersion).toBe(3);
    expect(next[0].title).toBe('Rail revised');
  });

  it('applies a newer stage version', () => {
    const current = [{ _id: 'job-1', stage: 'JOB_PREP', stageVersion: 1, title: 'Rail' }];
    const next = applyJobRealtimeToList(
      current,
      {
        entityId: 'job-1',
        patch: { _id: 'job-1', stage: 'TAKEOFF_COMPLETE', stageVersion: 2, title: 'Rail' },
      },
      keep,
    );
    expect(next[0].stage).toBe('TAKEOFF_COMPLETE');
    expect(next[0].stageVersion).toBe(2);
  });
});

describe('stage conflict copy', () => {
  it('names the current stage and who changed it when that name is already known', () => {
    expect(stageConflictMessage('Fabrication', 'Employee One')).toBe(
      'This job’s stage changed to Fabrication while you were editing. Review the change and try again. Employee One made that change.',
    );
    expect(stageConflictMessage('Fabrication', null)).toBe(
      'This job’s stage changed to Fabrication while you were editing. Review the change and try again.',
    );
  });
});
