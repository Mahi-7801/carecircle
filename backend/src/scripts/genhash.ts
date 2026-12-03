import { hashPassword, verifyPassword } from '../utils/password.js';

const h = hashPassword('Password123!');
console.log('HASH:', h);
console.log('VERIFY:', verifyPassword('Password123!', h));
