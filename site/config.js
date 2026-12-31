// 上線前要填的設定。留空的功能會自動隱藏，不會壞掉。
export const CONFIG = {
  // Google Maps JavaScript API 金鑰。留空時 Google 只給開發用的浮水印地圖。
  // 這把金鑰會公開在網頁裡，靠 Google Cloud 的網站限制與每日上限防盜用，不是秘密。
  googleMapsKey: 'AIzaSyCLH-SGldgdrby5lnVcSZRElisbaIBao8k',
  // 「回報錯誤或補充」的表單網址（例如 Google 表單）。可用 {id}、{name} 帶入場館。
  reportFormUrl: '',
  // 「登記固定團」的表單網址。可用 {id}、{name} 帶入場館。
  groupFormUrl: '',
};
