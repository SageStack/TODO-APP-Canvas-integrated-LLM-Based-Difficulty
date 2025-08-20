import './globals.css';
import React from 'react';

export const metadata = { title: 'My To-Do (Canvas)', description: 'Assignments with difficulty scoring' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
