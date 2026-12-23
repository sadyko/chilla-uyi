-- BED_BOOKING_V1 — бронь койки в стационаре.
--
-- Пациентка договаривается о пребывании заранее: с какого числа, на сколько,
-- в какую палату. До этого на табло коек будущего не было — только кто лежит
-- сейчас, и обещанные места держали в голове или на бумаге. Бронь — это
-- пациент + койка + даты заезда и выезда; палату можно забронировать целиком
-- (тот же смысл, что whole_ward у госпитализации).
--
-- Даты — календарные дни клиники, выезд не включается (с 20.11 по 30.11 —
-- десять ночей). Пересечения по койке (и по палате, когда она целиком)
-- запрещает сервер. В день заезда бронь превращается в госпитализацию:
-- status 'arrived' и ссылка на неё; отменённая остаётся в истории.
CREATE TABLE bed_bookings (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id   INTEGER NOT NULL REFERENCES patients(id),
  ward_id      INTEGER NOT NULL REFERENCES wards(id),
  bed_id       INTEGER NOT NULL REFERENCES beds(id),
  whole_ward   INTEGER NOT NULL DEFAULT 0,
  check_in     TEXT NOT NULL,
  check_out    TEXT NOT NULL,
  note         TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','arrived','cancelled')),
  admission_id INTEGER REFERENCES admissions(id),
  created_by   INTEGER REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  CHECK (check_out > check_in)
);
CREATE INDEX idx_bed_bookings_bed ON bed_bookings(bed_id, status, check_in);
CREATE INDEX idx_bed_bookings_patient ON bed_bookings(patient_id, status);
