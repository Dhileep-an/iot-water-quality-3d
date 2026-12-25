import type { TelemetryPacket } from './packet'

const DB_NAME = 'iot-water-quality-3d-db'
const DB_VERSION = 1
const STORE_NAME = 'telemetry_ring'
const MAX_RING_SIZE = 2000

let memoryRing: TelemetryPacket[] = []

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { autoIncrement: true })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => resolve(null)
  })
}

export async function appendTelemetryRecord(packet: TelemetryPacket): Promise<void> {
  memoryRing.push(packet)
  if (memoryRing.length > MAX_RING_SIZE) {
    memoryRing = memoryRing.slice(memoryRing.length - MAX_RING_SIZE)
  }

  const db = await openDb()
  if (!db) return

  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    const store = tx.objectStore(STORE_NAME)
    store.add(packet)

    const countReq = store.count()
    countReq.onsuccess = () => {
      const excess = countReq.result - MAX_RING_SIZE
      if (excess > 0) {
        let deleted = 0
        const cursorReq = store.openCursor()
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result
          if (cursor && deleted < excess) {
            cursor.delete()
            deleted++
            cursor.continue()
          }
        }
      }
    }
    tx.oncomplete = () => {
      db.close()
      resolve()
    }
    tx.onerror = () => {
      db.close()
      resolve()
    }
  })
}

export async function getTelemetryHistory(limit = 500): Promise<TelemetryPacket[]> {
  const db = await openDb()
  if (!db) {
    return memoryRing.slice(-limit)
  }

  return new Promise((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const store = tx.objectStore(STORE_NAME)
    const req = store.getAll()
    req.onsuccess = () => {
      const all = (req.result as TelemetryPacket[]) ?? []
      db.close()
      resolve(all.slice(-limit))
    }
    req.onerror = () => {
      db.close()
      resolve(memoryRing.slice(-limit))
    }
  })
}

export async function clearTelemetryHistory(): Promise<void> {
  memoryRing = []
  const db = await openDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).clear()
    tx.oncomplete = () => {
      db.close()
      resolve()
    }
    tx.onerror = () => {
      db.close()
      resolve()
    }
  })
}

export function telemetryToCsv(records: readonly TelemetryPacket[]): string {
  const header = 'received_at,device_ts,seq,rssi,source,ph,turbidity_ntu,temperature_c,amplified_v,pump_active'
  const rows = records.map((r) =>
    [
      new Date(r.received_at).toISOString(),
      r.device_ts,
      r.seq,
      r.rssi,
      r.source,
      r.ph.toFixed(3),
      r.turbidity.toFixed(2),
      r.temperature.toFixed(2),
      r.amplifiedV.toFixed(3),
      r.pumpActive ? 1 : 0,
    ].join(',')
  )
  return [header, ...rows].join('\n')
}
