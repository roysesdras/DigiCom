/**
 * DigiCom - IndexedDB Offline Storage & Sync Engine
 * Sovereign Client-Side Persistent Store
 */

class DigiStore {
  constructor() {
    this.dbName = 'digicom_offline_db';
    this.dbVersion = 1;
    this.db = null;
  }

  async init() {
    if (this.db) return this.db;

    return new Promise((resolve, reject) => {
      const request = indexedDB.open(this.dbName, this.dbVersion);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;

        // Store: contacts
        if (!db.objectStoreNames.contains('contacts')) {
          db.createObjectStore('contacts', { keyPath: 'id' });
        }

        // Store: messages
        if (!db.objectStoreNames.contains('messages')) {
          const msgStore = db.createObjectStore('messages', { keyPath: 'id' });
          msgStore.createIndex('senderId', 'senderId', { unique: false });
          msgStore.createIndex('receiverId', 'receiverId', { unique: false });
          msgStore.createIndex('timestamp', 'timestamp', { unique: false });
        }

        // Store: outbox (pending messages sent while offline)
        if (!db.objectStoreNames.contains('outbox')) {
          db.createObjectStore('outbox', { keyPath: 'id' });
        }
      };

      request.onsuccess = (event) => {
        this.db = event.target.result;
        console.log('[+] DigiStore IndexedDB initialized successfully.');
        resolve(this.db);
        this.scheduleBackgroundPrune();
      };

      request.onerror = (event) => {
        console.error('[-] DigiStore IndexedDB error:', event.target.error);
        reject(event.target.error);
      };
    });
  }

  // --- CONTACTS METHODS ---
  async saveContacts(arg1, arg2) {
    if (!this.db) await this.init();
    const currentUserId = arg2 ? arg1 : null;
    const contactsList = arg2 || arg1 || [];
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('contacts', 'readwrite');
      const store = tx.objectStore('contacts');
      // Wipe stale contacts so previous accounts never bleed over
      store.clear();
      contactsList.forEach(contact => {
        store.put({ ...contact, _ownerUserId: currentUserId ? String(currentUserId) : null });
      });
      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
    });
  }

  async getContacts(currentUserId = null) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('contacts', 'readonly');
      const store = tx.objectStore('contacts');
      const request = store.getAll();
      request.onsuccess = () => {
        const allContacts = request.result || [];
        if (!currentUserId) return resolve(allContacts);
        const filtered = allContacts.filter(c => !c._ownerUserId || String(c._ownerUserId) === String(currentUserId));
        resolve(filtered);
      };
      request.onerror = (e) => reject(e.target.error);
    });
  }

  // --- MESSAGES METHODS ---
  async saveMessage(msg) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('messages', 'readwrite');
      const store = tx.objectStore('messages');
      store.put(msg);
      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
    });
  }

  async saveMessagesBatch(messages) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('messages', 'readwrite');
      const store = tx.objectStore('messages');
      messages.forEach(msg => store.put(msg));
      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
    });
  }

  async getMessage(id) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('messages', 'readonly');
      const store = tx.objectStore('messages');
      const request = store.get(id);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = (e) => reject(e.target.error);
    });
  }

  async updateMessageContent(id, newContent, isEdited = 1, editedAt = null) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('messages', 'readwrite');
      const store = tx.objectStore('messages');
      const request = store.get(id);
      request.onsuccess = () => {
        const msg = request.result;
        if (msg) {
          if (typeof msg.content === 'object' && msg.content !== null) {
            msg.content.text = newContent;
          } else {
            msg.content = { type: 'text', text: newContent };
          }
          msg.is_edited = isEdited;
          msg.isEdited = isEdited;
          if (editedAt) msg.edited_at = editedAt;
          store.put(msg);
        }
        resolve(true);
      };
      request.onerror = (e) => reject(e.target.error);
      tx.onerror = (e) => reject(e.target.error);
    });
  }

  async deleteMessage(id) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('messages', 'readwrite');
      const store = tx.objectStore('messages');
      store.delete(id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
    });
  }

  async clearMessagesForChat(currentUserId, targetUserId) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('messages', 'readwrite');
      const store = tx.objectStore('messages');
      const cId = String(currentUserId || '').replace(/^admin_/, '');
      const tId = String(targetUserId || '').replace(/^admin_/, '');
      const request = store.openCursor();
      request.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          const m = cursor.value;
          const sId = String(m.senderId || m.sender_id || '').replace(/^admin_/, '');
          const rId = String(m.receiverId || m.receiver_id || '').replace(/^admin_/, '');
          if ((sId === cId && rId === tId) || (sId === tId && rId === cId)) {
            cursor.delete();
          }
          cursor.continue();
        } else {
          resolve(true);
        }
      };
      request.onerror = (err) => reject(err.target.error);
    });
  }

  async clearMessagesForSalon(salonId) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('messages', 'readwrite');
      const store = tx.objectStore('messages');
      const targetSalonId = String(salonId || '');
      const request = store.openCursor();
      request.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          const m = cursor.value;
          const rId = String(m.receiverId || m.receiver_id || '');
          if (rId === targetSalonId) {
            cursor.delete();
          }
          cursor.continue();
        } else {
          resolve(true);
        }
      };
      request.onerror = (err) => reject(err.target.error);
    });
  }

  async getMessages(currentUserId, targetUserId, limit = 20, beforeTimestamp = null) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('messages', 'readonly');
      const store = tx.objectStore('messages');
      const index = store.index('timestamp');
      const cId = String(currentUserId);
      const tId = String(targetUserId);

      let keyRange = null;
      if (beforeTimestamp) {
        keyRange = IDBKeyRange.upperBound(beforeTimestamp, true);
      }

      const results = [];
      const cursorRequest = index.openCursor(keyRange, 'prev');

      cursorRequest.onsuccess = (event) => {
        const cursor = event.target.result;
        if (cursor && results.length < limit) {
          const m = cursor.value;
          const sId = String(m.senderId || m.sender_id || '');
          const rId = String(m.receiverId || m.receiver_id || '');
          if ((sId === cId && rId === tId) || (sId === tId && rId === cId)) {
            results.push(m);
          }
          cursor.continue();
        } else {
          // Sort ascending chronologically
          results.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
          resolve(results);
        }
      };

      cursorRequest.onerror = (e) => reject(e.target.error);
    });
  }

  // --- OUTBOX METHODS (OFFLINE QUEUE) ---
  async addToOutbox(msgPayload) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('outbox', 'readwrite');
      const store = tx.objectStore('outbox');
      store.put(msgPayload);
      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
    });
  }

  async getOutbox() {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('outbox', 'readonly');
      const store = tx.objectStore('outbox');
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = (e) => reject(e.target.error);
    });
  }

  async removeFromOutbox(id) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('outbox', 'readwrite');
      const store = tx.objectStore('outbox');
      store.delete(id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
    });
  }

  async pruneOldMessages(maxTotalMessages = 100) {
    if (!this.db) await this.init();
    try {
      const tx = this.db.transaction('messages', 'readwrite');
      const store = tx.objectStore('messages');
      const countReq = store.count();
      const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();

      countReq.onsuccess = () => {
        const index = store.index('timestamp');
        const cursorReq = index.openCursor(); // Ascending (oldest first)
        let deleted = 0;
        const total = countReq.result || 0;
        const toKeep = maxTotalMessages;

        cursorReq.onsuccess = (e) => {
          const cursor = e.target.result;
          if (cursor) {
            const m = cursor.value;
            const isOld = m.timestamp && m.timestamp < fifteenDaysAgo;
            const isExcess = (total - deleted) > toKeep;

            if (isOld || isExcess) {
              cursor.delete();
              deleted++;
              cursor.continue();
            }
          }
        };
      };
    } catch (e) {
      console.warn('[-] DigiStore prune warning:', e);
    }
  }

  async pruneOldAudioNotes(maxDays = 30) {
    if (!this.db) await this.init();
    try {
      const tx = this.db.transaction('messages', 'readwrite');
      const store = tx.objectStore('messages');
      const cutoffDate = new Date(Date.now() - maxDays * 24 * 60 * 60 * 1000).toISOString();
      const index = store.index('timestamp');
      const cursorReq = index.openCursor();

      let prunedCount = 0;
      cursorReq.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          const m = cursor.value;
          let isAudio = false;
          if (m.type === 'audio' || (typeof m.content === 'string' && m.content.includes('"type":"audio"'))) {
            isAudio = true;
          }
          if (isAudio && m.timestamp && m.timestamp < cutoffDate) {
            cursor.delete();
            prunedCount++;
          }
          cursor.continue();
        } else if (prunedCount > 0) {
          console.log(`[+] DigiStore IndexedDB pruned ${prunedCount} audio note(s) older than ${maxDays} days.`);
        }
      };
    } catch (e) {
      console.warn('[-] DigiStore audio prune warning:', e);
    }
  }

  scheduleBackgroundPrune() {
    const runPrune = () => {
      this.pruneOldMessages(100);
      this.pruneOldAudioNotes(30);
    };
    if ('requestIdleCallback' in window) {
      requestIdleCallback(runPrune, { timeout: 5000 });
    } else {
      setTimeout(runPrune, 3000);
    }
  }

  async clearAllStores() {
    if (!this.db) {
      try { await this.init(); } catch (e) {}
    }
    if (!this.db) return false;

    return new Promise((resolve) => {
      try {
        const tx = this.db.transaction(['contacts', 'messages', 'outbox'], 'readwrite');
        tx.objectStore('contacts').clear();
        tx.objectStore('messages').clear();
        tx.objectStore('outbox').clear();
        tx.oncomplete = () => {
          console.log('[+] DigiStore cleared successfully on logout.');
          resolve(true);
        };
        tx.onerror = () => resolve(false);
      } catch (e) {
        console.warn('[-] Error clearing DigiStore:', e);
        resolve(false);
      }
    });
  }
}

// Global Singleton Instance
window.digiStore = new DigiStore();
