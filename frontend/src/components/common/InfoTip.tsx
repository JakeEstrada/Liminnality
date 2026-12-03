import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { IconButton, Tooltip } from '@mui/material';

/** A small (i) that holds an explanation until someone asks for it. */
export default function InfoTip({ title }: { title: string }) {
  return (
    <Tooltip
      title={title}
      arrow
      enterTouchDelay={0}
      leaveTouchDelay={5000}
      slotProps={{
        tooltip: {
          sx: {
            maxWidth: 640,
            fontSize: 16,
            lineHeight: 1.45,
            px: 2.5,
            py: 2,
            opacity: 1,
            backgroundColor: (theme) => (theme.palette.mode === 'dark' ? '#1c1c1c' : '#ffffff'),
            color: (theme) => (theme.palette.mode === 'dark' ? '#f5f5f5' : '#1a1a1a'),
            border: '1px solid',
            borderColor: 'divider',
            boxShadow: 8,
          },
        },
        arrow: {
          sx: {
            color: (theme) => (theme.palette.mode === 'dark' ? '#1c1c1c' : '#ffffff'),
          },
        },
      }}
    >
      <IconButton
        size="small"
        aria-label={title}
        sx={{ p: 0.25, color: 'text.secondary' }}
      >
        <InfoOutlinedIcon sx={{ fontSize: 18 }} />
      </IconButton>
    </Tooltip>
  );
}
