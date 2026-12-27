import type { DatabaseSync } from 'node:sqlite';

export function isLocalLlmAddress(address: string) {
  try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(address).hostname); } catch { return false; }
}

/** Shared schema initialization without network, task recovery, or access to the production database. */
export function initializeLlmSchema(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS llm_connections (
      id TEXT PRIMARY KEY,name TEXT NOT NULL,protocol TEXT NOT NULL,base_url TEXT NOT NULL,
      api_prefix TEXT NOT NULL DEFAULT '',chat_path TEXT NOT NULL DEFAULT '',models_path TEXT NOT NULL DEFAULT '',
      api_key TEXT NOT NULL DEFAULT '',enabled INTEGER NOT NULL DEFAULT 1,use_proxy INTEGER NOT NULL DEFAULT 0,allow_no_key INTEGER NOT NULL DEFAULT 0,
      timeout INTEGER NOT NULL DEFAULT 120,concurrency INTEGER NOT NULL DEFAULT 2,location TEXT NOT NULL DEFAULT 'unknown',
      created_at TEXT NOT NULL,updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS llm_models (
      connection_id TEXT NOT NULL,model_id TEXT NOT NULL,text_capability TEXT NOT NULL DEFAULT 'unknown',
      vision_capability TEXT NOT NULL DEFAULT 'unknown',capability_source TEXT NOT NULL DEFAULT 'unknown',
      verified_at TEXT,updated_at TEXT NOT NULL,PRIMARY KEY(connection_id,model_id)
    );
    CREATE TABLE IF NOT EXISTS llm_preferences (key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS llm_jobs (
      id TEXT PRIMARY KEY,status TEXT NOT NULL,operation TEXT NOT NULL,connection_id TEXT NOT NULL,model_id TEXT NOT NULL,
      input TEXT NOT NULL,result TEXT NOT NULL DEFAULT '',error TEXT NOT NULL DEFAULT '',retry_of TEXT,
      created_at TEXT NOT NULL,started_at TEXT,finished_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_llm_jobs_status ON llm_jobs(status,created_at);
    CREATE TABLE IF NOT EXISTS prompt_localizations (
      prompt_id TEXT NOT NULL,language TEXT NOT NULL,original_hash TEXT NOT NULL,content TEXT NOT NULL,
      connection_id TEXT NOT NULL,model_id TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(prompt_id,language)
    );
    CREATE TABLE IF NOT EXISTS chat_conversations (
      id TEXT PRIMARY KEY,title TEXT NOT NULL DEFAULT '新对话',connection_id TEXT NOT NULL,model_id TEXT NOT NULL,
      created_at TEXT NOT NULL,updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_conversations_updated ON chat_conversations(updated_at DESC);
    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,role TEXT NOT NULL,content TEXT NOT NULL DEFAULT '',
      images TEXT NOT NULL DEFAULT '[]',status TEXT NOT NULL DEFAULT 'done',error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_messages_conversation ON chat_messages(conversation_id,created_at);
  `);
  const chatMessageColumns = db.prepare('PRAGMA table_info(chat_messages)').all() as { name: string }[];
  if (!chatMessageColumns.some(column => column.name === 'images')) {
    db.exec("ALTER TABLE chat_messages ADD COLUMN images TEXT NOT NULL DEFAULT '[]'");
  }
  const columns = db.prepare('PRAGMA table_info(llm_connections)').all() as { name: string }[];
  if (!columns.some(column => column.name === 'allow_no_key')) {
    db.exec('ALTER TABLE llm_connections ADD COLUMN allow_no_key INTEGER NOT NULL DEFAULT 0');
    for (const row of db.prepare('SELECT id,base_url FROM llm_connections').all() as { id: string; base_url: string }[]) {
      if (isLocalLlmAddress(row.base_url)) db.prepare('UPDATE llm_connections SET allow_no_key=1 WHERE id=?').run(row.id);
    }
  }
}
