/**
 * FloorPlansPage — Full-page floor plan editor for one job.
 * Route: /floor-plans?jobId=
 * Docs: ../../../docs/PAGES.md#floorplanspagetsx
 */
import { useEffect, useState } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import { Box, Button, Typography } from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import FloorPlanWorkspace, { floorPlanReturnHref } from '../floorPlan/FloorPlanWorkspace';
import api from '../utils/axios';

export default function FloorPlansPage() {
  const [params] = useSearchParams();
  const jobId = params.get('jobId') || '';
  const [title, setTitle] = useState('');

  useEffect(() => {
    if (!jobId) return undefined;
    let cancelled = false;
    api.get(`/jobs/${jobId}`)
      .then((response) => {
        if (!cancelled) setTitle(response.data?.title || '');
      })
      .catch(() => {
        if (!cancelled) setTitle('');
      });
    return () => {
      cancelled = true;
    };
  }, [jobId]);

  if (!jobId) {
    return (
      <Box sx={{ p: 3 }}>
        <Typography sx={{ mb: 2 }}>Open a job, then choose Floor plans.</Typography>
        <Button component={RouterLink} to="/pipeline" variant="outlined">Back to pipeline</Button>
      </Box>
    );
  }

  return (
    <Box sx={{ height: '100vh', overflow: 'hidden', display: 'flex', flexDirection: 'column', bgcolor: 'background.default', minHeight: 0 }}>
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          px: 1.5,
          py: 0.75,
          borderBottom: '1px solid',
          borderColor: 'divider',
          flexShrink: 0,
        }}
      >
        <Button
          component={RouterLink}
          to={floorPlanReturnHref(jobId, params.get('from'))}
          size="small"
          startIcon={<ArrowBackIcon />}
        >
          Back to job
        </Button>
        <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
          {title || 'Floor plans'}
        </Typography>
      </Box>
      <Box sx={{ flex: 1, minHeight: 0, p: 1, display: 'flex', flexDirection: 'column' }}>
        <FloorPlanWorkspace job={{ _id: jobId, title }} fullPage />
      </Box>
    </Box>
  );
}
