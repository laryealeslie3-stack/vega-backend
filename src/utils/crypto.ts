import { createHash, createHmac, randomBytes, randomInt } from 'crypto';
import { hash, verify } from '@node-rs/argon2';

export const hashPassword = (password: string) => hash(password);
export const verifyPassword = (hashed: string, password: string) => verify(hashed, password);

export const randomToken = (bytes = 48) => randomBytes(bytes).toString('base64url');
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** 6 digits, for codes a person types over from an email */
export const randomCode = () => String(randomInt(1_000_000)).padStart(6, '0');
/** For short codes: without the server's key, a stolen hash cannot be guessed back by trying every code */
export const keyedHash = (value: string, key: string) => createHmac('sha256', key).update(value).digest('hex');
