// ================= KONFIGURASI MQTT =================
const MQTT_BROKER = 'wss://broker.hivemq.com:8884/mqtt';
const TOPIC_DATA = 'irigasi/data';
const TOPIC_CONTROL = 'irigasi/control';
const TOPIC_CONFIG = 'irigasi/config';

let mqttClient = null;
let dataReceived = false; // Track apakah sudah pernah terima data
let thresholdLocked = false; // Lock threshold setelah user update
let thresholdLockTimer = null; // Timer untuk unlock threshold

// ================= DATA STORAGE =================
const maxDataPoints = 20;
let chartData = {
    temperature: [],
    humidity: [],
    soil: [],
    lux: [],
    labels: []
};

// ================= ANOMALI DETECTION =================
let lastSensorData = {
    temp: null,
    hum: null,
    soil: null,
    lux: null
};

let anomalyCount = {
    temp: 0,
    hum: 0,
    soil: 0,
    lux: 0
};

// ================= SCHEDULE MANAGEMENT =================
let scheduleActive = false;
let wateringSchedule = {
    time: null,  // Format "HH:MM"
    duration: 10, // Detik
    lastWatered: null
};
let scheduleCheckInterval = null;
let autoWateringInProgress = false;
let countdownInterval = null;

// ================= MQTT CONNECTION =================
function connectMQTT() {
    try {
        mqttClient = mqtt.connect(MQTT_BROKER, {
            clientId: 'dashboard_' + Math.random().toString(16).substr(2, 8),
            clean: true,
            reconnectPeriod: 1000
        });

        mqttClient.on('connect', () => {
            console.log('Connected to MQTT Broker');
            updateConnectionStatus(true);
            mqttClient.subscribe(TOPIC_DATA, (err) => {
                if (!err) {
                    console.log('Subscribed to', TOPIC_DATA);
                    showWaitingMessage();
                }
            });
        });

        mqttClient.on('message', (topic, message) => {
            if (topic === TOPIC_DATA) {
                if (!dataReceived) {
                    dataReceived = true;
                    hideWaitingMessage();
                }
                handleSensorData(JSON.parse(message.toString()));
            }
        });

        mqttClient.on('error', (error) => {
            console.error('MQTT Error:', error);
            updateConnectionStatus(false);
        });

        mqttClient.on('offline', () => {
            console.log('MQTT Offline');
            updateConnectionStatus(false);
        });

        mqttClient.on('reconnect', () => {
            console.log('MQTT Reconnecting...');
        });

    } catch (error) {
        console.error('MQTT Connection Error:', error);
        updateConnectionStatus(false);
    }
}

// ================= UPDATE CONNECTION STATUS =================
function updateConnectionStatus(connected) {
    const statusDot = document.getElementById('mqttStatus');
    const statusText = document.getElementById('statusText');

    if (connected) {
        statusDot.classList.add('connected');
        statusDot.classList.remove('disconnected');
        statusText.textContent = 'Terhubung';
    } else {
        statusDot.classList.remove('connected');
        statusDot.classList.add('disconnected');
        statusText.textContent = 'Terputus';
        dataReceived = false;
        showWaitingMessage();
    }
}

// ================= SHOW WAITING MESSAGE =================
function showWaitingMessage() {
    // Tampilkan pesan menunggu data di sensor cards
    document.getElementById('tempValue').textContent = '--';
    document.getElementById('humValue').textContent = '--';
    document.getElementById('soilValue').textContent = '--';
    document.getElementById('luxValue').textContent = '--';

    // Tambahkan kelas untuk animasi pulse
    const sensorValues = document.querySelectorAll('.sensor-value');
    sensorValues.forEach(val => {
        val.style.opacity = '0.5';
        val.style.animation = 'pulse 2s infinite';
    });

    // Update status
    document.getElementById('pumpStatus').textContent = 'WAIT';
    document.getElementById('modeDisplay').textContent = 'WAIT';
}

// ================= HIDE WAITING MESSAGE =================
function hideWaitingMessage() {
    const sensorValues = document.querySelectorAll('.sensor-value');
    sensorValues.forEach(val => {
        val.style.opacity = '1';
        val.style.animation = 'none';
    });
}

// ================= HANDLE SENSOR DATA =================
function handleSensorData(data) {
    console.log('Received data:', data);

    // Validasi data - pastikan semua field ada dan valid
    if (typeof data.suhu === 'undefined' || 
        typeof data.kelembapan === 'undefined' ||
        typeof data.soil === 'undefined' ||
        typeof data.lux === 'undefined') {
        console.warn('Data tidak lengkap, diabaikan');
        return;
    }

    // Update sensor values hanya jika data valid
    if (!isNaN(data.suhu)) {
        document.getElementById('tempValue').textContent = data.suhu.toFixed(1);
    }
    
    if (!isNaN(data.kelembapan)) {
        document.getElementById('humValue').textContent = data.kelembapan.toFixed(1);
    }
    
    if (!isNaN(data.soil)) {
        document.getElementById('soilValue').textContent = data.soil;
    }
    
    if (!isNaN(data.lux)) {
        document.getElementById('luxValue').textContent = data.lux.toFixed(1);
    }

    // Update mode and pump status
    if (data.mode) {
        const modeDisplay = document.getElementById('modeDisplay');
        modeDisplay.textContent = data.mode;
        modeDisplay.className = 'mode-badge ' + (data.mode === 'MANUAL' ? 'manual' : '');
    }

    if (data.pump) {
        const pumpStatus = document.getElementById('pumpStatus');
        pumpStatus.textContent = data.pump;
        pumpStatus.className = 'pump-badge ' + (data.pump === 'ON' ? 'on' : '');
    }

    // Update threshold values HANYA jika tidak sedang di-lock
    // Dan hanya update pertama kali saja
    if (!thresholdLocked && !dataReceived) {
        updateThresholdForm(data);
    }

    // Add to chart data hanya jika semua data valid
    if (!isNaN(data.suhu) && !isNaN(data.kelembapan) && 
        !isNaN(data.soil) && !isNaN(data.lux)) {
        addChartData(data);
    }

    // Check for anomalies
    checkAnomalies(data);
}

// ================= UPDATE THRESHOLD FORM =================
function updateThresholdForm(data) {
    if (typeof data.soil_min !== 'undefined') {
        document.getElementById('soilThreshold').value = data.soil_min;
    }
    if (typeof data.temp_min !== 'undefined') {
        document.getElementById('tempThreshold').value = data.temp_min;
    }
    if (typeof data.lux_min !== 'undefined') {
        document.getElementById('luxThreshold').value = data.lux_min;
    }
    if (typeof data.hum_min !== 'undefined') {
        document.getElementById('humThreshold').value = data.hum_min;
    }
    console.log('Threshold form updated from ESP32 data');
}

// ================= LOCK THRESHOLD =================
function lockThreshold(duration = 15000) {
    // Lock threshold untuk mencegah overwrite dari ESP32
    thresholdLocked = true;
    console.log('Threshold locked for', duration, 'ms');
    
    // Hapus timer lama jika ada
    if (thresholdLockTimer) {
        clearTimeout(thresholdLockTimer);
    }
    
    // Set timer baru untuk unlock
    thresholdLockTimer = setTimeout(() => {
        thresholdLocked = false;
        console.log('Threshold unlocked');
    }, duration);
}

// ================= ADD DATA TO CHARTS =================
function addChartData(data) {
    const now = new Date();
    const timeLabel = now.getHours().toString().padStart(2, '0') + ':' + 
                      now.getMinutes().toString().padStart(2, '0') + ':' +
                      now.getSeconds().toString().padStart(2, '0');

    chartData.labels.push(timeLabel);
    chartData.temperature.push(data.suhu);
    chartData.humidity.push(data.kelembapan);
    chartData.soil.push(data.soil);
    chartData.lux.push(data.lux);

    // Keep only last maxDataPoints
    if (chartData.labels.length > maxDataPoints) {
        chartData.labels.shift();
        chartData.temperature.shift();
        chartData.humidity.shift();
        chartData.soil.shift();
        chartData.lux.shift();
    }

    // Update charts
    updateCharts();
}

// ================= ANOMALI DETECTION =================
function checkAnomalies(data) {
    // Hanya cek anomali jika data valid
    if (isNaN(data.suhu) || isNaN(data.kelembapan) || 
        isNaN(data.soil) || isNaN(data.lux)) {
        return;
    }

    const alerts = [];

    // Check for negative values
    if (data.suhu < 0) {
        alerts.push({
            icon: '⚠️',
            title: 'Anomali Sensor Suhu',
            message: 'Nilai suhu negatif terdeteksi. Periksa sensor DHT22!',
            type: 'danger'
        });
    }

    if (data.kelembapan < 0) {
        alerts.push({
            icon: '⚠️',
            title: 'Anomali Sensor Kelembapan',
            message: 'Nilai kelembapan negatif terdeteksi. Periksa sensor DHT22!',
            type: 'danger'
        });
    }

    if (data.lux < 0) {
        alerts.push({
            icon: '⚠️',
            title: 'Anomali Sensor Cahaya',
            message: 'Nilai cahaya negatif terdeteksi. Periksa sensor BH1750!',
            type: 'danger'
        });
    }

    // Check soil moisture at max value (sensor unplugged)
    if (data.soil >= 4095) {
        alerts.push({
            icon: '🔌',
            title: 'Sensor Kelembapan Tanah Bermasalah',
            message: 'Nilai maksimum tercapai (4095). Sensor mungkin tidak terpasang dengan benar atau kabel terputus!',
            type: 'danger'
        });
    }

    // Check soil moisture at min value (short circuit atau terendam air)
    if (data.soil === 0) {
        alerts.push({
            icon: '💦',
            title: 'Sensor Kelembapan Tanah Bermasalah',
            message: 'Nilai minimum tercapai (0). Sensor mungkin short circuit atau terendam air!',
            type: 'danger'
        });
    }

    // Check for constant values (stuck sensor)
    if (lastSensorData.temp !== null) {
        if (Math.abs(data.suhu - lastSensorData.temp) < 0.01) {
            anomalyCount.temp++;
        } else {
            anomalyCount.temp = 0;
        }

        if (Math.abs(data.kelembapan - lastSensorData.hum) < 0.01) {
            anomalyCount.hum++;
        } else {
            anomalyCount.hum = 0;
        }

        if (data.soil === lastSensorData.soil) {
            anomalyCount.soil++;
        } else {
            anomalyCount.soil = 0;
        }

        if (Math.abs(data.lux - lastSensorData.lux) < 0.1) {
            anomalyCount.lux++;
        } else {
            anomalyCount.lux = 0;
        }

        // Alert if value hasn't changed for 10 readings
        if (anomalyCount.temp >= 10) {
            alerts.push({
                icon: '🔄',
                title: 'Sensor Suhu Tidak Berubah',
                message: 'Sensor suhu menunjukkan nilai konstan. Sensor mungkin macet!',
                type: 'warning'
            });
            anomalyCount.temp = 0; // Reset to avoid spam
        }

        if (anomalyCount.hum >= 10) {
            alerts.push({
                icon: '🔄',
                title: 'Sensor Kelembapan Tidak Berubah',
                message: 'Sensor kelembapan menunjukkan nilai konstan. Sensor mungkin macet!',
                type: 'warning'
            });
            anomalyCount.hum = 0;
        }

        if (anomalyCount.soil >= 10 && data.soil !== 4095 && data.soil !== 0) {
            alerts.push({
                icon: '🔄',
                title: 'Sensor Tanah Tidak Berubah',
                message: 'Sensor tanah menunjukkan nilai konstan. Periksa koneksi sensor!',
                type: 'warning'
            });
            anomalyCount.soil = 0;
        }

        if (anomalyCount.lux >= 10) {
            alerts.push({
                icon: '🔄',
                title: 'Sensor Cahaya Tidak Berubah',
                message: 'Sensor cahaya menunjukkan nilai konstan. Periksa koneksi I2C!',
                type: 'warning'
            });
            anomalyCount.lux = 0;
        }
    }

    // Check optimal conditions for chili
    if (data.suhu < 20 || data.suhu > 30) {
        alerts.push({
            icon: '🌡️',
            title: 'Suhu Tidak Optimal',
            message: `Suhu ${data.suhu.toFixed(1)}°C di luar rentang optimal untuk cabai (20-30°C)`,
            type: 'warning'
        });
    }

    if (data.kelembapan < 50 || data.kelembapan > 70) {
        alerts.push({
            icon: '💧',
            title: 'Kelembapan Udara Tidak Optimal',
            message: `Kelembapan ${data.kelembapan.toFixed(1)}% di luar rentang optimal untuk cabai (50-70%)`,
            type: 'warning'
        });
    }

    // Cahaya terlalu rendah lebih penting untuk tanaman
    if (data.lux < 10000) {
        alerts.push({
            icon: '☀️',
            title: 'Intensitas Cahaya Kurang',
            message: `Cahaya ${data.lux.toFixed(0)} lux terlalu rendah untuk cabai (minimal 10000 lux)`,
            type: 'warning'
        });
    }

    // Store current values
    lastSensorData = {
        temp: data.suhu,
        hum: data.kelembapan,
        soil: data.soil,
        lux: data.lux
    };

    // Display alerts
    displayAlerts(alerts);
}

// ================= DISPLAY ALERTS =================
function displayAlerts(alerts) {
    const container = document.getElementById('alertContainer');
    
    // Filter out watering progress alert
    const existingWateringAlert = document.getElementById('wateringProgressAlert');
    
    // Jangan hapus semua alert, hanya update jika ada alert baru
    if (alerts.length === 0) {
        // Hapus alert lama setelah 10 detik tidak ada masalah
        setTimeout(() => {
            // Jangan hapus watering progress alert
            if (!existingWateringAlert) {
                container.innerHTML = '';
            }
        }, 10000);
        return;
    }

    // Clear existing alerts except watering progress
    const alertsToKeep = container.querySelectorAll('.watering-progress');
    container.innerHTML = '';
    alertsToKeep.forEach(alert => container.appendChild(alert));
    
    // Add new alerts
    alerts.forEach(alert => {
        const alertDiv = document.createElement('div');
        alertDiv.className = `alert ${alert.type}`;
        alertDiv.innerHTML = `
            <span class="alert-icon">${alert.icon}</span>
            <div class="alert-content">
                <h4>${alert.title}</h4>
                <p>${alert.message}</p>
            </div>
        `;
        container.appendChild(alertDiv);
    });
}

// ================= CHARTS =================
let charts = {};

function initCharts() {
    const chartConfig = (label, color, data) => ({
        type: 'line',
        data: {
            labels: chartData.labels,
            datasets: [{
                label: label,
                data: data,
                borderColor: color,
                backgroundColor: color + '20',
                borderWidth: 3,
                tension: 0.4,
                fill: true,
                pointRadius: 4,
                pointHoverRadius: 6
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: true,
            animation: {
                duration: 750
            },
            plugins: {
                legend: {
                    display: true,
                    position: 'top'
                },
                tooltip: {
                    enabled: true,
                    mode: 'index',
                    intersect: false
                }
            },
            scales: {
                y: {
                    beginAtZero: true,
                    grid: {
                        color: 'rgba(0, 0, 0, 0.05)'
                    }
                },
                x: {
                    grid: {
                        display: false
                    }
                }
            }
        }
    });

    charts.temp = new Chart(document.getElementById('tempChart'), 
        chartConfig('Suhu (°C)', '#f5576c', chartData.temperature));
    
    charts.hum = new Chart(document.getElementById('humChart'), 
        chartConfig('Kelembapan Udara (%)', '#00f2fe', chartData.humidity));
    
    charts.soil = new Chart(document.getElementById('soilChart'), 
        chartConfig('Kelembapan Tanah (ADC)', '#38f9d7', chartData.soil));
    
    charts.lux = new Chart(document.getElementById('luxChart'), 
        chartConfig('Intensitas Cahaya (lux)', '#fee140', chartData.lux));
}

function updateCharts() {
    // Hanya update jika ada data
    if (chartData.labels.length === 0) {
        return;
    }

    Object.values(charts).forEach(chart => {
        chart.data.labels = chartData.labels;
        chart.update('none'); // Update without animation for smooth realtime
    });

    charts.temp.data.datasets[0].data = chartData.temperature;
    charts.hum.data.datasets[0].data = chartData.humidity;
    charts.soil.data.datasets[0].data = chartData.soil;
    charts.lux.data.datasets[0].data = chartData.lux;
}

// ================= CONTROL BUTTONS =================
document.getElementById('btnOn').addEventListener('click', () => {
    if (mqttClient && mqttClient.connected) {
        mqttClient.publish(TOPIC_CONTROL, 'ON');
        console.log('Sent: ON');
        
        // Visual feedback
        showToast('✅ Perintah NYALAKAN pompa terkirim');
    } else {
        showToast('❌ Tidak terhubung ke broker MQTT');
    }
});

document.getElementById('btnOff').addEventListener('click', () => {
    if (mqttClient && mqttClient.connected) {
        mqttClient.publish(TOPIC_CONTROL, 'OFF');
        console.log('Sent: OFF');
        
        showToast('✅ Perintah MATIKAN pompa terkirim');
    } else {
        showToast('❌ Tidak terhubung ke broker MQTT');
    }
});

document.getElementById('btnAuto').addEventListener('click', () => {
    if (mqttClient && mqttClient.connected) {
        mqttClient.publish(TOPIC_CONTROL, 'AUTO');
        console.log('Sent: AUTO');
        
        showToast('✅ Mode AUTO diaktifkan');
    } else {
        showToast('❌ Tidak terhubung ke broker MQTT');
    }
});

// ================= THRESHOLD FORM =================
document.getElementById('thresholdForm').addEventListener('submit', (e) => {
    e.preventDefault();

    const config = {
        soil_min: parseInt(document.getElementById('soilThreshold').value),
        temp_min: parseFloat(document.getElementById('tempThreshold').value),
        lux_min: parseFloat(document.getElementById('luxThreshold').value),
        hum_min: parseFloat(document.getElementById('humThreshold').value)
    };

    if (mqttClient && mqttClient.connected) {
        // Lock threshold selama 15 detik untuk mencegah overwrite
        lockThreshold(15000);
        
        mqttClient.publish(TOPIC_CONFIG, JSON.stringify(config));
        console.log('Config sent:', config);
        
        // Tambahkan visual indicator untuk form
        const submitBtn = e.target.querySelector('button[type="submit"]');
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span class="btn-icon">⏳</span> Mengirim...';
        
        // Re-enable button setelah 2 detik
        setTimeout(() => {
            submitBtn.disabled = false;
            submitBtn.innerHTML = '<span class="btn-icon">💾</span> Simpan Pengaturan';
        }, 2000);
        
        showToast('✅ Pengaturan threshold berhasil disimpan!');
    } else {
        showToast('❌ Tidak terhubung ke MQTT broker. Coba lagi!');
    }
});

// ================= PREVENT FORM AUTO-UPDATE =================
// Tambahkan event listener untuk detect perubahan manual
const thresholdInputs = ['soilThreshold', 'tempThreshold', 'luxThreshold', 'humThreshold'];
thresholdInputs.forEach(inputId => {
    document.getElementById(inputId).addEventListener('input', () => {
        // Lock threshold sementara saat user sedang mengedit
        lockThreshold(5000);
    });
    
    document.getElementById(inputId).addEventListener('focus', () => {
        // Lock saat user focus ke input
        lockThreshold(30000); // Lock lebih lama saat focus
    });
});

// ================= SCHEDULE MANAGEMENT =================

// Load schedule from localStorage
function loadScheduleFromStorage() {
    const saved = localStorage.getItem('wateringSchedule');
    if (saved) {
        const data = JSON.parse(saved);
        wateringSchedule = data.schedule;
        scheduleActive = data.active;
        
        if (scheduleActive) {
            document.getElementById('wateringTime').value = wateringSchedule.time;
            document.getElementById('wateringDuration').value = wateringSchedule.duration;
            updateScheduleDisplay();
            startScheduleCheck();
        }
    }
}

// Save schedule to localStorage
function saveScheduleToStorage() {
    localStorage.setItem('wateringSchedule', JSON.stringify({
        schedule: wateringSchedule,
        active: scheduleActive
    }));
}

// Update schedule display
function updateScheduleDisplay() {
    const statusBadge = document.getElementById('scheduleStatus');
    const activeScheduleInfo = document.getElementById('activeScheduleInfo');
    
    if (scheduleActive) {
        statusBadge.textContent = 'Aktif';
        statusBadge.classList.add('active');
        activeScheduleInfo.style.display = 'block';
        
        document.getElementById('displayWateringTime').textContent = wateringSchedule.time;
        document.getElementById('displayWateringDuration').textContent = wateringSchedule.duration + ' detik';
        
        // Start countdown
        startCountdown();
    } else {
        statusBadge.textContent = 'Nonaktif';
        statusBadge.classList.remove('active');
        activeScheduleInfo.style.display = 'none';
        
        // Stop countdown
        if (countdownInterval) {
            clearInterval(countdownInterval);
        }
    }
}

// Start countdown to next watering
function startCountdown() {
    if (countdownInterval) {
        clearInterval(countdownInterval);
    }
    
    countdownInterval = setInterval(() => {
        const now = new Date();
        const [hours, minutes] = wateringSchedule.time.split(':');
        
        // Create target time for today
        let target = new Date();
        target.setHours(parseInt(hours), parseInt(minutes), 0, 0);
        
        // If target time has passed today, set for tomorrow
        if (target <= now) {
            target.setDate(target.getDate() + 1);
        }
        
        const diff = target - now;
        const hoursLeft = Math.floor(diff / (1000 * 60 * 60));
        const minutesLeft = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
        const secondsLeft = Math.floor((diff % (1000 * 60)) / 1000);
        
        const countdownText = `${hoursLeft.toString().padStart(2, '0')}:${minutesLeft.toString().padStart(2, '0')}:${secondsLeft.toString().padStart(2, '0')}`;
        document.getElementById('nextWateringCountdown').textContent = countdownText;
    }, 1000);
}

// Start schedule check
function startScheduleCheck() {
    // Check every 30 seconds
    if (scheduleCheckInterval) {
        clearInterval(scheduleCheckInterval);
    }
    
    scheduleCheckInterval = setInterval(() => {
        checkSchedule();
    }, 30000); // Check setiap 30 detik
    
    // Check immediately
    checkSchedule();
}

// Check schedule
function checkSchedule() {
    if (!scheduleActive || autoWateringInProgress) {
        return;
    }
    
    const now = new Date();
    const currentTime = now.getHours().toString().padStart(2, '0') + ':' + 
                        now.getMinutes().toString().padStart(2, '0');
    
    console.log('Checking schedule:', currentTime, 'vs', wateringSchedule.time);
    
    if (currentTime === wateringSchedule.time) {
        // Check if already watered today
        const today = now.toDateString();
        
        if (wateringSchedule.lastWatered !== today) {
            console.log('Starting scheduled watering...');
            startAutoWatering();
            wateringSchedule.lastWatered = today;
            saveScheduleToStorage();
        }
    }
}

// Start auto watering
function startAutoWatering() {
    if (!mqttClient || !mqttClient.connected) {
        console.error('MQTT not connected, cannot start auto watering');
        showToast('❌ Gagal memulai penyiraman - MQTT terputus');
        return;
    }
    
    autoWateringInProgress = true;
    
    // Turn ON pump
    mqttClient.publish(TOPIC_CONTROL, 'ON');
    console.log('Auto watering: Pump ON');
    
    showToast('💧 Penyiraman otomatis dimulai - Durasi: ' + wateringSchedule.duration + ' detik');
    
    // Create progress notification
    showWateringProgress(wateringSchedule.duration);
    
    // Schedule pump OFF
    setTimeout(() => {
        mqttClient.publish(TOPIC_CONTROL, 'OFF');
        console.log('Auto watering: Pump OFF');
        autoWateringInProgress = false;
        showToast('✅ Penyiraman otomatis selesai');
    }, wateringSchedule.duration * 1000);
}

// Show watering progress
function showWateringProgress(duration) {
    const container = document.getElementById('alertContainer');
    const alertDiv = document.createElement('div');
    alertDiv.className = `alert info watering-progress`;
    alertDiv.id = 'wateringProgressAlert';
    alertDiv.innerHTML = `
        <span class="alert-icon">💧</span>
        <div class="alert-content">
            <h4>Penyiraman Otomatis Berlangsung</h4>
            <p>Pompa akan mati otomatis dalam ${duration} detik</p>
            <div class="progress-bar">
                <div class="progress-fill" id="wateringProgressFill"></div>
            </div>
        </div>
    `;
    container.appendChild(alertDiv);
    
    // Animate progress bar
    let elapsed = 0;
    const progressInterval = setInterval(() => {
        elapsed += 0.1;
        const percent = (elapsed / duration) * 100;
        const fill = document.getElementById('wateringProgressFill');
        if (fill) {
            fill.style.width = percent + '%';
        }
        
        if (elapsed >= duration) {
            clearInterval(progressInterval);
            setTimeout(() => {
                if (alertDiv.parentNode) {
                    alertDiv.remove();
                }
            }, 3000);
        }
    }, 100);
}

// ================= SCHEDULE FORM SUBMIT =================
document.getElementById('scheduleForm').addEventListener('submit', (e) => {
    e.preventDefault();
    
    const time = document.getElementById('wateringTime').value;
    const duration = parseInt(document.getElementById('wateringDuration').value);
    
    if (!time || !duration) {
        showToast('❌ Mohon isi semua field');
        return;
    }
    
    wateringSchedule.time = time;
    wateringSchedule.duration = duration;
    wateringSchedule.lastWatered = null; // Reset
    
    scheduleActive = true;
    saveScheduleToStorage();
    updateScheduleDisplay();
    startScheduleCheck();
    
    showToast('✅ Jadwal penyiraman berhasil diaktifkan!');
    console.log('Schedule activated:', wateringSchedule);
});

// ================= STOP SCHEDULE =================
document.getElementById('btnStopSchedule').addEventListener('click', () => {
    scheduleActive = false;
    
    if (scheduleCheckInterval) {
        clearInterval(scheduleCheckInterval);
    }
    
    if (countdownInterval) {
        clearInterval(countdownInterval);
    }
    
    saveScheduleToStorage();
    updateScheduleDisplay();
    
    showToast('⏹️ Jadwal penyiraman dinonaktifkan');
    console.log('Schedule deactivated');
});

// ================= TOAST NOTIFICATION =================
function showToast(message) {
    // Buat toast notification
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    document.body.appendChild(toast);

    // Show toast
    setTimeout(() => {
        toast.classList.add('show');
    }, 100);

    // Hide and remove toast
    setTimeout(() => {
        toast.classList.remove('show');
        setTimeout(() => {
            if (toast.parentNode) {
                document.body.removeChild(toast);
            }
        }, 300);
    }, 3000);
}

// ================= INITIALIZATION =================
window.addEventListener('DOMContentLoaded', () => {
    console.log('Dashboard Initialized');
    console.log('Menunggu data dari ESP32...');
    
    initCharts();
    connectMQTT();
    loadScheduleFromStorage(); // Load saved schedule
    
    // Tampilkan pesan awal
    showWaitingMessage();
});

// ================= VISIBILITY CHANGE =================
document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        console.log('Dashboard hidden');
    } else {
        console.log('Dashboard visible');
        // Reconnect jika perlu
        if (mqttClient && !mqttClient.connected) {
            connectMQTT();
        }
    }
});