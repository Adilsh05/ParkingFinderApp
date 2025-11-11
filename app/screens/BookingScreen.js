// /app/screens/BookingScreen.js
import React, { useState, useEffect } from 'react';
import { 
  View, Text, TextInput, ScrollView, TouchableOpacity, StyleSheet, Alert,
  PermissionsAndroid,
  Platform
} from 'react-native';
import Header from '../components/Header';
import AnimatedButton from '../components/AnimatedButton';
import notifee, { AndroidImportance, EventType } from '@notifee/react-native';
import { auth, db } from '../services/firebaseConfig';
import { doc, getDoc, updateDoc, addDoc, collection } from 'firebase/firestore';

// Вспомогательная функция для генерации последовательности чисел
const generateNumbers = (start, end) => Array.from({ length: end - start + 1 }, (_, i) => start + i);

// Компонент выбора времени
const ExpandableTimePicker = ({ initialTime = "18:00", onTimeChange }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [hour, setHour] = useState("18");
  const [minute, setMinute] = useState("00");

  useEffect(() => {
    if (initialTime && initialTime.includes(':')) {
      const parts = initialTime.split(':');
      setHour(parts[0]);
      setMinute(parts[1]);
    }
  }, [initialTime]);

  const handleDone = () => {
    onTimeChange(`${hour}:${minute}`);
    setIsOpen(false);
  };

  return (
    <View style={pickerStyles.container}>
      {!isOpen ? (
        <TouchableOpacity onPress={() => setIsOpen(true)} style={pickerStyles.display}>
          <Text style={pickerStyles.displayText}>{`${hour}:${minute}`}</Text>
        </TouchableOpacity>
      ) : (
        <View style={pickerStyles.expanded}>
          <View style={pickerStyles.pickerRow}>
            <ScrollView style={pickerStyles.column} showsVerticalScrollIndicator={false}>
              {generateNumbers(0, 23).map(num => {
                const numStr = num.toString().padStart(2, '0');
                return (
                  <TouchableOpacity key={num} onPress={() => setHour(numStr)} style={pickerStyles.option}>
                    <Text style={[pickerStyles.optionText, hour === numStr && pickerStyles.selectedOption]}>{numStr}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
            <Text style={pickerStyles.separator}>:</Text>
            <ScrollView style={pickerStyles.column} showsVerticalScrollIndicator={false}>
              {generateNumbers(0, 59).map(num => {
                const numStr = num.toString().padStart(2, '0');
                return (
                  <TouchableOpacity key={num} onPress={() => setMinute(numStr)} style={pickerStyles.option}>
                    <Text style={[pickerStyles.optionText, minute === numStr && pickerStyles.selectedOption]}>{numStr}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
          <TouchableOpacity onPress={handleDone} style={pickerStyles.doneButton}>
            <Text style={pickerStyles.doneButtonText}>Готово</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
};

export default function BookingScreen({ route, navigation }) {
  const { parkingId: passedId } = route.params || {};
  const [licensePlate, setLicensePlate] = useState('');
  const [startTime, setStartTime] = useState('18:00');
  const [endTime, setEndTime] = useState('18:00');
  const [parkingId, setParkingId] = useState(passedId || '');
  const [pricePerHour, setPricePerHour] = useState(null);
  const [available, setAvailable] = useState(null);

  // Создание канала уведомлений Notifee
  useEffect(() => {
    async function createChannel() {
      await notifee.createChannel({
        id: 'booking-reminders',
        name: 'Напоминания о парковке',
        importance: AndroidImportance.HIGH,
      });
    }
    createChannel();
  }, []);

  // Разрешение на уведомления Android 13+
  useEffect(() => {
    if (Platform.OS === 'android' && Platform.Version >= 33) {
      PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)
        .then(result => {
          console.log(result === PermissionsAndroid.RESULTS.GRANTED
            ? '🔔 Разрешение предоставлено'
            : '🚫 Разрешение отклонено');
        })
        .catch(console.warn);
    }
  }, []);

  // Обработка нажатий кнопок уведомлений
  useEffect(() => {
    const unsubscribe = notifee.onForegroundEvent(async ({ type, detail }) => {
      if (type === EventType.ACTION_PRESS && detail.pressAction.id === 'extend') {
        const { bookingId, oldEndTime } = detail.notification.data;
        try {
          const end = new Date(oldEndTime);
          end.setMinutes(end.getMinutes() + 30);
          const newEnd = end.toTimeString().slice(0, 5);

          const ref = doc(db, 'bookings', bookingId);
          await updateDoc(ref, { endTime: newEnd });

          await notifee.displayNotification({
            title: 'Бронь продлена',
            body: `Парковка продлена до ${newEnd}`,
            android: { channelId: 'booking-reminders' },
          });
        } catch (e) {
          console.error('❌ Ошибка продления:', e);
        }
      }
    });

    return () => unsubscribe();
  }, []);

  // Проверка доступности парковки
  useEffect(() => {
    if (parkingId) checkAvailability(parkingId);
  }, [parkingId]);

  const checkAvailability = async (id) => {
    try {
      const ref = doc(db, 'parkings', id);
      const snap = await getDoc(ref);
      if (snap.exists()) {
        const data = snap.data();
        if (data.available <= 0) {
          Alert.alert('Недоступна', 'На этой парковке нет свободных мест');
          navigation.navigate('Main');
        } else {
          setPricePerHour(data.pricePerHour);
          setAvailable(data.available);
        }
      } else {
        Alert.alert('Ошибка', 'Парковка не найдена');
      }
    } catch (e) {
      console.error('Ошибка получения парковки:', e);
      Alert.alert('Ошибка', 'Не удалось загрузить данные парковки');
    }
  };

  const handleBooking = async () => {
    if (!licensePlate.trim() || !startTime.trim() || !parkingId.trim()) {
      Alert.alert('Ошибка', 'Заполните все обязательные поля');
      return;
    }

    const userId = auth.currentUser?.uid;
    if (!userId) {
      Alert.alert('Ошибка', 'Пользователь не авторизован');
      return;
    }

    const createdAt = new Date();
    let finalPrice = null;
    let costMessage = 'Оплата после выезда';

    if (endTime.trim() && pricePerHour) {
      const startDate = new Date(`1970-01-01T${startTime}:00`);
      const endDate = new Date(`1970-01-01T${endTime}:00`);
      const hours = Math.max(1, Math.ceil((endDate - startDate) / 3600000));
      finalPrice = hours * pricePerHour;
      costMessage = `Стоимость: ${finalPrice} ₽`;
    }

    const bookingData = { userId, parkingId, licensePlate, startTime, endTime: endTime.trim() || null, price: finalPrice, createdAt: createdAt.toISOString() };

    try {
      const docRef = await addDoc(collection(db, 'bookings'), bookingData);
      const bookingId = docRef.id;

      if (available > 0) {
        const ref = doc(db, 'parkings', parkingId);
        await updateDoc(ref, { available: available - 1 });
      }

      // Планируем уведомления
      if (endTime.trim()) {
        const now = new Date();
        const [h, m] = endTime.split(':');
        const endDateTime = new Date(now);
        endDateTime.setHours(+h, +m, 0);
        if (endDateTime < now) endDateTime.setDate(endDateTime.getDate() + 1);

        const notify15 = new Date(endDateTime);
        notify15.setMinutes(notify15.getMinutes() - 15);

        if (notify15 > now) {
          await notifee.createTriggerNotification(
            { title: 'Напоминание', body: `До конца бронирования осталось 15 минут (${endTime})`, android: { channelId: 'booking-reminders' } },
            { type: 1, timestamp: notify15.getTime() }
          );
        }

        const notifyExtend = new Date(endDateTime);
        notifyExtend.setMinutes(endDateTime.getMinutes() - 5);

        if (notifyExtend > now) {
          await notifee.createTriggerNotification(
            {
              title: 'Продлить бронь?',
              body: 'Продлить парковку ещё на 30 минут?',
              android: { channelId: 'booking-reminders', actions: [{ title: 'Продлить', pressAction: { id: 'extend' } }] },
              data: { bookingId, oldEndTime: endDateTime.toISOString() },
            },
            { type: 1, timestamp: notifyExtend.getTime() }
          );
        }
      }

      Alert.alert('Успешно', `Место забронировано. ${costMessage}`);
      navigation.navigate('Main');
    } catch (err) {
      console.error('Ошибка бронирования:', err);
      Alert.alert('Ошибка', 'Не удалось сохранить бронь');
    }
  };

  return (
    <View style={styles.container}>
      <Header title="Бронирование" />
      <Text style={styles.label}>Номер автомобиля</Text>
      <TextInput style={styles.input} value={licensePlate} onChangeText={text => setLicensePlate(text.toUpperCase())} placeholder="А123БВ82" />
      <Text style={styles.label}>ID парковки</Text>
      <TextInput style={styles.input} value={parkingId} onChangeText={setParkingId} onBlur={() => checkAvailability(parkingId)} placeholder="Введите ID" />
      <Text style={styles.label}>Время начала</Text>
      <ExpandableTimePicker initialTime={startTime} onTimeChange={setStartTime} />
      <Text style={styles.label}>Время окончания (необязательно)</Text>
      <ExpandableTimePicker initialTime={endTime} onTimeChange={setEndTime} />
      <AnimatedButton title="Забронировать" onPress={handleBooking} />
      <AnimatedButton title="Назад" onPress={() => navigation.goBack()} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 20 },
  input: { borderWidth: 1, borderColor: '#ccc', borderRadius: 10, padding: 10, marginBottom: 15, backgroundColor: '#fff' },
  label: { fontSize: 14, marginBottom: 5, color: '#333' },
});

const pickerStyles = StyleSheet.create({
  container: { width: '100%', marginBottom: 15 },
  display: { padding: 10, borderWidth: 1, borderColor: '#ccc', borderRadius: 10, backgroundColor: '#fff' },
  displayText: { fontSize: 18, textAlign: 'center' },
  expanded: { borderWidth: 1, borderColor: '#ccc', borderRadius: 10, padding: 10, backgroundColor: '#fff' },
  pickerRow: { flexDirection: 'row', alignItems: 'center', height: 150 },
  column: { flex: 1 },
  separator: { fontSize: 24, marginHorizontal: 10 },
  option: { paddingVertical: 8, alignItems: 'center' },
  optionText: { fontSize: 18, color: '#333' },
  selectedOption: { fontWeight: 'bold', color: 'green' },
  doneButton: { marginTop: 10, backgroundColor: 'green', paddingVertical: 8, borderRadius: 5, alignItems: 'center' },
  doneButtonText: { color: '#fff', fontSize: 16 },
});
