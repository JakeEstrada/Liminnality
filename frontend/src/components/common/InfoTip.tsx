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
      slotProps={{ tooltip: { sx: { maxWidth: 320, fontSize: 13 } } }}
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
