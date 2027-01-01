BEGIN TRANSACTION;
CREATE TABLE acks (
  alert TEXT NOT NULL, person TEXT NOT NULL, received INTEGER NOT NULL, seen INTEGER, PRIMARY KEY (alert, person)
) WITHOUT ROWID;
CREATE TABLE alerts (
  rev INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, level TEXT NOT NULL, text TEXT NOT NULL, cordada TEXT NOT NULL,
  lat REAL, lon REAL, at INTEGER NOT NULL, sender TEXT NOT NULL, sender_id TEXT NOT NULL, cancelled INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE cordadas (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, active INTEGER NOT NULL);
INSERT INTO "cordadas" VALUES('80b4ddf4-ef69-4515-90f2-6e633353fd68','C1','Cordada 1',1);
CREATE TABLE entities (
  id TEXT PRIMARY KEY, op_id TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL,
  updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL, deleted INTEGER NOT NULL, rev INTEGER NOT NULL UNIQUE, cordada TEXT NOT NULL DEFAULT '');
CREATE TABLE history (
  id TEXT NOT NULL, op_id TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL,
  updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL, deleted INTEGER NOT NULL, rev INTEGER NOT NULL,
  applied INTEGER NOT NULL, cordada TEXT NOT NULL DEFAULT '');
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO "meta" VALUES('equipo_rev','6');
INSERT INTO "meta" VALUES('firma','3aa66d5ff257f36bcbed94cbe0aebc849332134299b1517111bed7df528df58f');
INSERT INTO "meta" VALUES('server_id','cdc55227-8fdb-42ae-a207-4b2e7727d097');
CREATE TABLE people (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, role TEXT NOT NULL,
  cordada TEXT REFERENCES cordadas(id), admin INTEGER NOT NULL, active INTEGER NOT NULL, key_hash TEXT NOT NULL UNIQUE);
INSERT INTO "people" VALUES('f491d5d4-f941-4ba8-a4fb-b0354a85f2eb','L1','Laura','lider',NULL,0,1,'851529c951eefeb013bc0542307005668f121c2189ffba60e680ea4374509c83');
INSERT INTO "people" VALUES('d99c2e9c-f0ac-46d9-8893-4a54b48ec73c','C1-J1','Juana','jefe','80b4ddf4-ef69-4515-90f2-6e633353fd68',0,1,'435764b372c03451e9c5c011eba68eac7573ba1ddde4b0bb0d40dc2be96ec1bd');
INSERT INTO "people" VALUES('b846abb4-ceac-428a-aa30-7650ea20c309','C1-R1','Rosa','rescatista','80b4ddf4-ef69-4515-90f2-6e633353fd68',0,1,'69381c2d1adfc51e438392cc2c266a0aa198891b003686e00d1b10a4087b126a');
CREATE TABLE roles (role TEXT PRIMARY KEY, read TEXT NOT NULL, write TEXT NOT NULL);
INSERT INTO "roles" VALUES('lider','todo','todo');
INSERT INTO "roles" VALUES('planificacion','todo','todo');
INSERT INTO "roles" VALUES('jefe','todo','todo');
INSERT INTO "roles" VALUES('navegacion','todo','todo');
INSERT INTO "roles" VALUES('rescatista','cordada','nada');
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY, name TEXT NOT NULL, key_hash TEXT NOT NULL, created_at INTEGER NOT NULL, person TEXT);
CREATE INDEX entities_op ON entities(op_id);
CREATE INDEX history_id ON history(id);
COMMIT;
