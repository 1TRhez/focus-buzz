import storage from '@system.storage'

export const STORAGE_KEY = 'focus_buzz_settings_v3'

export const DEFAULTS = {
  sessionMin: 45,
  minGap: 2,
  maxGap: 5,
  keepAwake: true
}

// 把存储里读到的值夹到合法区间，并且保证 minGap < maxGap
export function sanitize(raw) {
  const s = raw || {}

  let sessionMin = Number(s.sessionMin)
  if (!sessionMin || sessionMin < 10) {
    sessionMin = DEFAULTS.sessionMin
  }
  if (sessionMin > 120) {
    sessionMin = 120
  }

  let minGap = Number(s.minGap)
  if (!minGap || minGap < 1) {
    minGap = DEFAULTS.minGap
  }
  if (minGap > 59) {
    minGap = 59
  }

  let maxGap = Number(s.maxGap)
  if (!maxGap || maxGap < 1) {
    maxGap = DEFAULTS.maxGap
  }
  if (maxGap <= minGap) {
    maxGap = minGap + 1
  }
  if (maxGap > 120) {
    maxGap = 120
  }

  return {
    sessionMin: sessionMin,
    minGap: minGap,
    maxGap: maxGap,
    keepAwake: s.keepAwake === undefined ? DEFAULTS.keepAwake : !!s.keepAwake
  }
}

// Vela 直接返回存储的字符串；也兼容把结果包装成 { value } 的实现。
function decodeSettings(data) {
  const value = data && data.value !== undefined ? data.value : data
  if (!value) {
    return sanitize(null)
  }
  try {
    return sanitize(typeof value === 'string' ? JSON.parse(value) : value)
  } catch (err) {
    console.log('invalid settings: ' + err)
    return sanitize(null)
  }
}

export function loadSettings(callback) {
  try {
    storage.get({
      key: STORAGE_KEY,
      success: function (data) {
        callback(decodeSettings(data))
      },
      fail: function (data, code) {
        console.log('load settings failed: ' + code)
        callback(sanitize(null))
      }
    })
  } catch (err) {
    console.log('load settings failed: ' + err)
    callback(sanitize(null))
  }
}

export function saveSettings(settings, callback) {
  try {
    storage.set({
      key: STORAGE_KEY,
      value: JSON.stringify(sanitize(settings)),
      success: function () {
        callback(true)
      },
      fail: function (data, code) {
        console.log('save settings failed: ' + code)
        callback(false)
      }
    })
  } catch (err) {
    console.log('save settings failed: ' + err)
    callback(false)
  }
}
