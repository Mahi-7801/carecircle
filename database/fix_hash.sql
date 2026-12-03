USE `carecircle`;
UPDATE `users` SET `password_hash` = 'scrypt$16384$8$1$15N+v8YC0l4RWaWv1q880w==$Rq4gMQIQnpjhKjS3hvRBwOlZHgu9k1heYQcCnPU75Bsm/Xx6OC75ze+dOr3/6atpdUQZHLbfVjbUGZt75tHSCQ==';
SELECT id, LEFT(password_hash, 16) AS prefix FROM users;
