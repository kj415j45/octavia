CREATE TABLE author_association (
    uid TEXT NOT NULL PRIMARY KEY,
    group_id TEXT NOT NULL
);

CREATE INDEX idx_author_association_group ON author_association(group_id);
CREATE UNIQUE INDEX idx_author_association_uid ON author_association(uid);
