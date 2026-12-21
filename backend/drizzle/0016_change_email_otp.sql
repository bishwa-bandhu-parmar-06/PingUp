-- Email change: a code sent to the new address (bound to it in the code hash).
ALTER TYPE "otp_purpose" ADD VALUE IF NOT EXISTS 'change_email';
