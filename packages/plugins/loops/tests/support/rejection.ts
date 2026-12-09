/** What a promise rejected with, or `undefined` when it did not reject: for a test that asserts the error's class. */
export const rejection = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return undefined;
};
