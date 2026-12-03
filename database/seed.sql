-- ============================================================
-- CareCircle - Seed data (development only)
-- Run AFTER schema.sql. Safe to re-run: uses INSERT IGNORE.
-- Password for all demo accounts: Password123!
-- Hash: scrypt via backend/src/utils/password.js
-- ============================================================

USE `carecircle`;

-- ------------------------------------------------------------
-- Users
-- ------------------------------------------------------------
INSERT IGNORE INTO `users` (`id`,`email`,`phone`,`password_hash`,`role`,`timezone`,`locale`) VALUES
(1,'grandma@carecircle.test','+919000000001','scrypt$16384$8$1$15N+v8YC0l4RWaWv1q880w==$Rq4gMQIQnpjhKjS3hvRBwOlZHgu9k1heYQcCnPU75Bsm/Xx6OC75ze+dOr3/6atpdUQZHLbfVjbUGZt75tHSCQ==','user','Asia/Kolkata','te'),
(2,'son@carecircle.test','+919000000002','scrypt$16384$8$1$15N+v8YC0l4RWaWv1q880w==$Rq4gMQIQnpjhKjS3hvRBwOlZHgu9k1heYQcCnPU75Bsm/Xx6OC75ze+dOr3/6atpdUQZHLbfVjbUGZt75tHSCQ==','user','Asia/Kolkata','en'),
(3,'daughter@carecircle.test','+919000000003','scrypt$16384$8$1$15N+v8YC0l4RWaWv1q880w==$Rq4gMQIQnpjhKjS3hvRBwOlZHgu9k1heYQcCnPU75Bsm/Xx6OC75ze+dOr3/6atpdUQZHLbfVjbUGZt75tHSCQ==','user','Asia/Kolkata','en'),
(4,'grandson@carecircle.test','+919000000004','scrypt$16384$8$1$15N+v8YC0l4RWaWv1q880w==$Rq4gMQIQnpjhKjS3hvRBwOlZHgu9k1heYQcCnPU75Bsm/Xx6OC75ze+dOr3/6atpdUQZHLbfVjbUGZt75tHSCQ==','user','Asia/Kolkata','en');

INSERT IGNORE INTO `user_profiles` (`user_id`,`full_name`,`gender`,`emergency_name`,`emergency_phone`) VALUES
(1,'Lakshmi Devi','female','Ravi Kumar','+919000000002'),
(2,'Ravi Kumar','male','Lakshmi Devi','+919000000001'),
(3,'Sunita Rani','female','Ravi Kumar','+919000000002'),
(4,'Arjun Kumar','male','Ravi Kumar','+919000000002');

-- ------------------------------------------------------------
-- Family
-- ------------------------------------------------------------
INSERT IGNORE INTO `families` (`id`,`name`,`timezone`,`created_by`) VALUES
(1,'Devi Family','Asia/Kolkata',2);

INSERT IGNORE INTO `family_members` (`id`,`family_id`,`user_id`,`role`,`status`) VALUES
(1,1,2,'ADMIN','ACTIVE'),
(2,1,1,'SENIOR','ACTIVE'),
(3,1,3,'CAREGIVER','ACTIVE'),
(4,1,4,'MEMBER','ACTIVE');

-- ------------------------------------------------------------
-- Medicines + schedules (grandma: 8AM, 12PM, 8PM daily)
-- ------------------------------------------------------------
INSERT IGNORE INTO `medicines` (`id`,`family_id`,`senior_user_id`,`name`,`dosage`,`food_note`,`doctor_name`,`start_date`,`status`,`created_by`) VALUES
(1,1,1,'Metformin','500 mg','AFTER_FOOD','Dr. Sharma','2026-01-01','ACTIVE',2),
(2,1,1,'Amlodipine','5 mg','AFTER_FOOD','Dr. Sharma','2026-01-01','ACTIVE',2),
(3,1,1,'Vitamin D3','60000 IU weekly','AFTER_FOOD','Dr. Sharma','2026-01-01','ACTIVE',2);

INSERT IGNORE INTO `medicine_schedules` (`id`,`medicine_id`,`label`,`time_of_day`,`recurrence`,`start_date`,`status`) VALUES
(1,1,'Morning dose','08:00:00','DAILY','2026-01-01','ACTIVE'),
(2,1,'Night dose','20:00:00','DAILY','2026-01-01','ACTIVE'),
(3,2,'Morning dose','08:00:00','DAILY','2026-01-01','ACTIVE'),
(4,2,'Night dose','20:00:00','DAILY','2026-01-01','ACTIVE'),
(5,3,'Weekly dose','09:00:00','CUSTOM','2026-01-01','ACTIVE');

INSERT IGNORE INTO `medicine_inventory` (`id`,`family_id`,`medicine_id`,`name`,`quantity`,`unit`,`refill_threshold`,`expiry_date`) VALUES
(1,1,1,'Metformin',45,'tablets',15,'2027-06-30'),
(2,1,2,'Amlodipine',8,'tablets',10,'2027-03-31'),
(3,1,3,'Vitamin D3',4,'sachets',2,'2027-12-31');

-- ------------------------------------------------------------
-- Doctors / appointments / tasks / expenses / check-ins / contacts
-- ------------------------------------------------------------
INSERT IGNORE INTO `doctors` (`id`,`family_id`,`name`,`specialty`,`hospital`,`phone`) VALUES
(1,1,'Dr. Sharma','General Physician','City Care Hospital','+919876543210');

INSERT IGNORE INTO `appointments` (`id`,`family_id`,`doctor_id`,`doctor_name`,`appointment_at`,`reason`,`created_by`) VALUES
(1,1,1,'Dr. Sharma','2026-12-15 10:30:00','Monthly BP review',2);

INSERT IGNORE INTO `care_tasks` (`id`,`family_id`,`title`,`description`,`assigned_to`,`due_at`,`priority`,`status`,`created_by`) VALUES
(1,1,'Collect medicine refill','Pick up Metformin from pharmacy',4,'2026-12-02 17:00:00','HIGH','TODO',2),
(2,1,'Visit grandma','Afternoon visit and tea',3,'2026-12-01 16:00:00','MEDIUM','IN_PROGRESS',2);

INSERT IGNORE INTO `care_expenses` (`id`,`family_id`,`category`,`amount`,`spent_on`,`paid_by`,`description`) VALUES
(1,1,'MEDICINE',240.00,'2026-11-28',2,'Metformin strip'),
(2,1,'DOCTOR',500.00,'2026-11-20',3,'Consultation fee');

INSERT IGNORE INTO `emergency_contacts` (`id`,`family_id`,`name`,`phone`,`relation`,`is_primary`) VALUES
(1,1,'Ravi Kumar','+919000000002','Son',1),
(2,1,'Sunita Rani','+919000000003','Daughter',0);

INSERT IGNORE INTO `health_records` (`id`,`family_id`,`user_id`,`recorded_by`,`kind`,`value_num1`,`value_num2`,`unit`,`measured_at`) VALUES
(1,1,1,3,'BLOOD_PRESSURE',138.00,88.00,'mmHg','2026-11-30 07:30:00'),
(2,1,1,1,'BLOOD_SUGAR',112.00,NULL,'mg/dL','2026-11-30 07:45:00'),
(3,1,1,3,'BLOOD_PRESSURE',132.00,84.00,'mmHg','2026-11-29 07:30:00');

INSERT IGNORE INTO `care_shifts` (`id`,`family_id`,`member_id`,`starts_at`,`ends_at`,`notes`,`created_by`) VALUES
(1,1,3,'2026-11-30 09:00:00','2026-11-30 13:00:00','Morning care',2),
(2,1,4,'2026-11-30 13:00:00','2026-11-30 18:00:00','Afternoon care',2);

INSERT IGNORE INTO `check_ins` (`id`,`family_id`,`user_id`,`period`,`expected_at`,`status`,`response`,`responded_at`) VALUES
(1,1,1,'MORNING','2026-11-30 08:00:00','SUBMITTED','FINE','2026-11-30 08:05:00');
