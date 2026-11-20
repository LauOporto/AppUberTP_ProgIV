import { z } from 'zod';
import { text } from './common.dto.js';

export const SendMessageSchema = z
  .object({
    rideId: z.string().uuid('rideId debe ser un UUID'),
    content: text(1, 1000, 'El mensaje')
  })
  .strict();

export const TypingIndicatorSchema = z
  .object({
    rideId: z.string().uuid('rideId debe ser un UUID'),
    isTyping: z.boolean()
  })
  .strict();

export type SendMessageDto = z.infer<typeof SendMessageSchema>;
export type TypingIndicatorDto = z.infer<typeof TypingIndicatorSchema>;
