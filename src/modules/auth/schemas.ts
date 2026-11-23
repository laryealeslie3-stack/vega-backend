import { z } from 'zod';
import { Role } from '../../schemas/entities';

// Customer sign-up requires >= 8 characters (owner's decision; the register screen's own client-side check is only 4).
// Reset / change password keep the vendor change-password screen's rule of >= 6.
const signupPassword = z.string().min(8, 'Password must be at least 8 characters').max(128);
const password = z.string().min(6, 'Password must be at least 6 characters').max(128);

export const RegisterBody = z.object({
  email: z.string().email(),
  password: signupPassword,
  name: z.string().trim().min(1).max(100),
  phone: z.string().trim().min(5).max(20).optional(),
  role: z.literal('user').optional().describe('Accepted for client compatibility; only customers can self-register'),
});
export const LoginBody = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  role: Role.optional().describe('Optional. The login screen only asks for email + password, so the role comes from the account. If sent, it must match (403 ROLE_MISMATCH).'),
});
export const GoogleBody = z.object({ idToken: z.string().min(10).describe('Google ID token obtained on the device') });
export const RefreshBody = z.object({ refreshToken: z.string().min(10) });
export const LogoutBody = z.object({ refreshToken: z.string().optional() }).nullish();
export const ForgotBody = z.object({ email: z.string().email() });
export const ResetBody = z.object({ token: z.string().min(10).describe('Token from the reset email'), password });
export const ChangePasswordBody = z.object({ currentPassword: z.string().min(1), newPassword: password });
