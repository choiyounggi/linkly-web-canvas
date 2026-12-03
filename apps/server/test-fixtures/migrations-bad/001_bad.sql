-- Fixture for migrate.test.ts: the first statement works, the second fails,
-- so the runner must roll the whole file back.
CREATE TABLE created_before_failure (id int);
SELECT function_that_does_not_exist();
