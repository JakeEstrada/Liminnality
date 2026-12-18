import { Fragment, useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { inlineParts, parseChatBlocks } from '../../utils/chatMarkdown';

function Inline({ text }: { text: string }) {
  return (
    <>
      {inlineParts(text).map((part, index) =>
        part.bold ? (
          <Box key={index} component="strong" sx={{ fontWeight: 700 }}>
            {part.text}
          </Box>
        ) : (
          <Fragment key={index}>{part.text}</Fragment>
        ),
      )}
    </>
  );
}

export default function ChatText({ text }: { text: string }) {
  const blocks = useMemo(() => parseChatBlocks(text), [text]);
  return (
    <Box sx={{ typography: 'body1', lineHeight: 1.65, wordBreak: 'break-word' }}>
      {blocks.map((block, index) => {
        if (block.kind === 'heading') {
          return (
            <Typography
              key={index}
              variant="subtitle1"
              sx={{ fontWeight: 700, mt: index === 0 ? 0 : 2, mb: 0.5 }}
            >
              <Inline text={block.text} />
            </Typography>
          );
        }
        if (block.kind === 'list') {
          return (
            <Box
              key={index}
              component={block.ordered ? 'ol' : 'ul'}
              sx={{ m: 0, mb: 1, pl: 3, '& li': { mb: 0.75 } }}
            >
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>
                  <Inline text={item} />
                </li>
              ))}
            </Box>
          );
        }
        return (
          <Typography key={index} component="p" sx={{ m: 0, mb: 1, whiteSpace: 'pre-line', lineHeight: 'inherit' }}>
            <Inline text={block.text} />
          </Typography>
        );
      })}
    </Box>
  );
}
