import { Redirect } from 'expo-router';
import React from 'react';

export default function AdminRedirect() {
  return <Redirect href="/(admin)/overview" />;
}
